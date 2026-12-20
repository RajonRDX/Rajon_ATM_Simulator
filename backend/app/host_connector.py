import re
import socket
import httpx
from datetime import datetime
from typing import Dict, Any, Optional
from .database import get_connection
from .epp_crypto import (
    decrypt_pin_from_ndc,
    verify_ansi_x919_mac,
    get_all_keys
)
from .cassette_manager import calculate_note_mix, execute_dispense, record_cash_retracted
from .ndc_protocol import (
    from_readable_ndc,
    format_readable_ndc,
    to_tcp_framed_bytes,
    parse_terminal_ndc_message,
    build_reply_4_for_3d_frontend,
    record_ndc_trace
)
from .ej_logger import log_ej, mask_pan

PENDING_TX: Dict[str, Dict[str, Any]] = {}
TX_COUNTER = 100


def get_terminal_config() -> Dict[str, Any]:
    conn = get_connection()
    cur = conn.cursor()
    cur.execute("SELECT * FROM terminal_config LIMIT 1")
    row = cur.fetchone()
    conn.close()
    return dict(row) if row else {}


def update_terminal_config(updates: Dict[str, Any]) -> Dict[str, Any]:
    conn = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    allowed = {
        "luno", "terminal_name", "service_mode", "host_ip", "host_port",
        "host_http_url", "hsm_http_url", "connection_mode", "auto_retract_seconds",
        "currency_symbol"
    }
    for k, v in updates.items():
        if k in allowed:
            cur.execute(f"UPDATE terminal_config SET {k} = ?, updated_at = ?", (v, now))
    conn.commit()
    conn.close()
    return get_terminal_config()


def _forward_to_baobab_host(
    raw_clean: str,
    cfg: Dict[str, Any],
    meta: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    '''
    Forwards raw NDC frame to external RAJON-HOST Simulator via TCP (2-byte length header)
    or HTTP POST /ndc (with optional atm_id, luno, emv_de55, emv_apdu_log).
    Returns {"ndc": raw_reply_str, "emv": optional_emv_dict} if Host responds.
    '''
    mode = (cfg.get("connection_mode") or "HYBRID").upper()
    if mode == "INTERNAL_ONLY":
        return None

    # 1. Try TCP Socket to Baobab Host (default 127.0.0.1:5000)
    if mode in ("TCP_SOCKET", "HYBRID"):
        host_ip = cfg.get("host_ip", "127.0.0.1")
        host_port = int(cfg.get("host_port", 5000))
        try:
            with socket.create_connection((host_ip, host_port), timeout=1.5) as sock:
                sock.sendall(to_tcp_framed_bytes(raw_clean))
                hdr = sock.recv(2)
                if len(hdr) == 2:
                    resp_len = int.from_bytes(hdr, byteorder="big")
                    if resp_len > 0:
                        resp_bytes = sock.recv(resp_len)
                        reply_str = resp_bytes.decode("latin-1", errors="ignore")
                        log_ej(f"TCP BAOBAB HOST REPLIED ({host_ip}:{host_port})", "HOST", "NETWORK", "INFO")
                        return {"ndc": reply_str, "emv": None}
        except Exception:
            pass

    # 2. Try HTTP endpoint on RAJON-HOST (default http://127.0.0.1:8000/ndc)
    host_url = (cfg.get("host_http_url") or "").rstrip("/")
    if host_url and mode in ("HTTP_HOST", "HYBRID"):
        body: Dict[str, Any] = {"ndc": format_readable_ndc(raw_clean)}
        if isinstance(meta, dict):
            for k in ("atm_id", "luno", "emv_de55", "emv_apdu_log"):
                if meta.get(k) is not None:
                    body[k] = meta[k]
        for path in ("/ndc", "/api/ndc/raw"):
            try:
                with httpx.Client(timeout=8.0) as client:
                    resp = client.post(
                        f"{host_url}{path}",
                        json=body,
                    )
                    if resp.status_code == 200:
                        data = resp.json()
                        if data.get("ndc"):
                            log_ej(f"HTTP RAJON-HOST REPLIED ({host_url}{path})", "HOST", "NETWORK", "INFO")
                            return {
                                "ndc": from_readable_ndc(data["ndc"]),
                                "emv": data.get("emv"),
                            }
            except Exception:
                continue

    return None


def process_ndc_gateway_frame_ext(ndc_input: str, meta: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    '''
    Extended Gateway Entrypoint returning {"ndc": readable_str_or_None, "emv": dict_or_None}.
    '''
    global TX_COUNTER
    cfg = get_terminal_config()
    raw_clean = from_readable_ndc(ndc_input)
    parsed = parse_terminal_ndc_message(raw_clean)
    msg_type = parsed.get("msg_type", "")

    record_ndc_trace(
        direction="ATM -> HOST",
        msg_class=msg_type[:1] or "?",
        msg_subclass=msg_type[1:2] or "0",
        summary=f"Gateway RX NDC [{msg_type}] Op={parsed.get('opcode', parsed.get('descriptor', parsed.get('device', '-')))}",
        raw_msg=raw_clean,
        parsed_fields=parsed
    )

    # First check if external RAJON-HOST handles it directly
    ext_res = _forward_to_baobab_host(raw_clean, cfg, meta=meta)
    if ext_res and ext_res.get("ndc"):
        ext_reply = ext_res["ndc"]
        record_ndc_trace(
            direction="HOST -> ATM",
            msg_class="4",
            msg_subclass="2",
            summary="RAJON-HOST External NDC Reply",
            raw_msg=ext_reply,
            parsed_fields={"source": "RAJON_HOST", "emv": ext_res.get("emv")}
        )
        return {"ndc": format_readable_ndc(ext_reply), "emv": ext_res.get("emv")}

    ndc_local = _process_local_gateway_frame(raw_clean, parsed, msg_type)
    return {"ndc": ndc_local, "emv": None}


def process_ndc_gateway_frame(ndc_input: str) -> Optional[str]:
    '''
    Main Gateway Entrypoint for `POST /ndc` from the 3D ATM Frontend.
    '''
    return process_ndc_gateway_frame_ext(ndc_input).get("ndc")


def _process_local_gateway_frame(raw_clean: str, parsed: Dict[str, Any], msg_type: str) -> Optional[str]:
    global TX_COUNTER

    # Handle Unsolicited Status (12)
    if msg_type == "12":
        dev = parsed.get("device", "")
        sev = parsed.get("severity", "0")
        log_ej(f"GATEWAY RX UNSOLICITED 12 [DEV={dev} SEV={sev}]", "UNSOL", "DEVICE", "WARN" if sev != "0" else "INFO")
        return None

    # Handle Solicited Status (22) - Confirm 'B' or Reversal '9'
    if msg_type == "22":
        desc = parsed.get("descriptor", "")
        info = parsed.get("info", "")
        rev_match = re.search(r"REV=(\d{4})", info)
        if desc == "9" and rev_match:
            ser = rev_match.group(1)
            pending = PENDING_TX.pop(ser, None)
            if pending:
                conn = get_connection()
                cur = conn.cursor()
                cur.execute(
                    "UPDATE sandbox_cards SET balance_bdt = balance_bdt + ? WHERE pan = ?",
                    (pending["amount"], pending["pan"])
                )
                conn.commit()
                conn.close()
                log_ej(f"REVERSAL EXECUTED FOR REF {ser}: +{pending['amount']} BDT", ser, "REVERSAL", "WARN")
        ser_match = re.search(r"SER=(\d{4})", info)
        if desc == "B" and ser_match:
            PENDING_TX.pop(ser_match.group(1), None)
        return None

    # Handle Solicited Transaction Request (11)
    if msg_type != "11":
        return None

    luno = parsed.get("luno", "001")
    coord = parsed.get("coord", "A")
    pan = parsed.get("pan", "")
    opcode = parsed.get("opcode", "")
    amount_major = int(parsed.get("amount_minor", 0)) // 100
    pin_buf = parsed.get("pin_buf", "")
    buf_b = parsed.get("buf_b", "")

    # 1. Verify MAC
    if not verify_ansi_x919_mac(raw_clean):
        log_ej("MAC VERIFICATION FAILED ON NDC 11 REQUEST", "SEC", "CRYPTO", "ERROR")
        reply = build_reply_4_for_3d_frontend(luno, coord, "96", "MAC ERROR - KEYS OUT OF SYNC")
        record_ndc_trace("HOST -> ATM", "4", "3", "NDC 4 Reply RC=96 (MAC Error)", reply, {"rc": "96"})
        return format_readable_ndc(reply)

    conn = get_connection()
    cur = conn.cursor()
    cur.execute("SELECT * FROM sandbox_cards WHERE pan = ?", (pan,))
    row = cur.fetchone()
    if not row:
        conn.close()
        reply = build_reply_4_for_3d_frontend(luno, coord, "14", "INVALID CARD NUMBER")
        return format_readable_ndc(reply)

    card = dict(row)
    masked = mask_pan(pan)

    if card["status"] in ("CAPTURED", "BLOCKED"):
        conn.close()
        reply = build_reply_4_for_3d_frontend(luno, coord, "62", "CARD RESTRICTED", card_flag="1")
        return format_readable_ndc(reply)

    # 2. Decrypt & Verify PIN Block under TPK
    clear_pin = decrypt_pin_from_ndc(pin_buf, pan)
    if clear_pin != card["pin_clear"]:
        tries = int(card["bad_pin_tries"]) + 1
        if tries >= 3:
            cur.execute("UPDATE sandbox_cards SET bad_pin_tries = ?, status = 'CAPTURED' WHERE pan = ?", (tries, pan))
            conn.commit()
            conn.close()
            log_ej(f"3 BAD PIN TRIES - CARD RETAINED ({masked})", "SEC", "SECURITY", "ERROR")
            reply = build_reply_4_for_3d_frontend(luno, coord, "75", "PIN TRIES EXCEEDED", card_flag="1")
            return format_readable_ndc(reply)
        cur.execute("UPDATE sandbox_cards SET bad_pin_tries = ? WHERE pan = ?", (tries, pan))
        conn.commit()
        conn.close()
        reply = build_reply_4_for_3d_frontend(luno, coord, "55", f"INCORRECT PIN ({3 - tries} TRIES LEFT)")
        return format_readable_ndc(reply)

    # Valid PIN
    cur.execute("UPDATE sandbox_cards SET bad_pin_tries = 0 WHERE pan = ?", (pan,))
    TX_COUNTER += 1
    serial = f"{TX_COUNTER % 10000:04d}"

    reply_raw = ""
    if opcode == "PV":
        log_ej(f"PIN VERIFIED OK FOR {masked}", serial, "CRYPTO", "INFO")
        reply_raw = build_reply_4_for_3d_frontend(luno, coord, "00", "PIN VERIFIED", serial=serial)

    elif opcode in ("AA", "BA"):
        if amount_major > 40000:
            reply_raw = build_reply_4_for_3d_frontend(luno, coord, "61", "EXCEEDS LIMIT BDT 40,000", serial=serial)
        elif amount_major > card["balance_bdt"]:
            reply_raw = build_reply_4_for_3d_frontend(luno, coord, "51", "INSUFFICIENT FUNDS", serial=serial)
        else:
            ok_mix, mix, reason = calculate_note_mix(amount_major)
            if not ok_mix:
                reply_raw = build_reply_4_for_3d_frontend(luno, coord, "13", "AMOUNT NOT AVAILABLE", serial=serial)
            else:
                new_bal = card["balance_bdt"] - amount_major
                cur.execute("UPDATE sandbox_cards SET balance_bdt = ? WHERE pan = ?", (new_bal, pan))
                execute_dispense(mix, masked, serial)
                PENDING_TX[serial] = {"pan": pan, "amount": amount_major}
                notes_list = [mix[1], mix[2], mix[3], mix[4]]
                log_ej(f"APPROVED WITHDRAWAL {amount_major} BDT (NOTES={notes_list})", serial, "TX", "INFO")
                reply_raw = build_reply_4_for_3d_frontend(
                    luno=luno,
                    coord=coord,
                    rc="00",
                    msg="APPROVED",
                    notes=notes_list,
                    serial=serial,
                    func="2",
                    bal=new_bal,
                    receipt_lines=[
                        "CASH WITHDRAWAL",
                        f"AMOUNT   BDT {amount_major:,.2f}",
                        f"AVAIL BAL BDT {new_bal:,.2f}",
                        f"REF {serial}"
                    ]
                )

    elif opcode == "CA":
        bal = card["balance_bdt"]
        log_ej(f"BALANCE INQUIRY {masked}: BDT {bal}", serial, "TX", "INFO")
        reply_raw = build_reply_4_for_3d_frontend(
            luno=luno,
            coord=coord,
            rc="00",
            msg="BALANCE",
            serial=serial,
            func="3",
            bal=bal,
            receipt_lines=[
                "BALANCE INQUIRY",
                f"AVAIL BAL BDT {bal:,.2f}",
                f"REF {serial}"
            ]
        )

    elif opcode == "DA":
        new_pin = decrypt_pin_from_ndc(buf_b, pan)
        if not new_pin or len(new_pin) != 4 or new_pin == card["pin_clear"]:
            reply_raw = build_reply_4_for_3d_frontend(luno, coord, "30", "INVALID NEW PIN", serial=serial)
        else:
            cur.execute("UPDATE sandbox_cards SET pin_clear = ? WHERE pan = ?", (new_pin, pan))
            log_ej(f"PIN CHANGED SUCCESSFULLY FOR {masked}", serial, "SECURITY", "INFO")
            reply_raw = build_reply_4_for_3d_frontend(
                luno=luno,
                coord=coord,
                rc="00",
                msg="PIN CHANGED",
                serial=serial,
                receipt_lines=["PIN CHANGE", "PIN CHANGED SUCCESSFULLY", f"REF {serial}"]
            )

    elif opcode == "EA":
        bal = card["balance_bdt"]
        reply_raw = build_reply_4_for_3d_frontend(
            luno=luno,
            coord=coord,
            rc="00",
            msg="MINI STATEMENT",
            serial=serial,
            bal=bal,
            receipt_lines=[
                "MINI STATEMENT",
                "14/11 ATM WDL     -2,000",
                "12/11 POS PURCH   -1,450",
                "10/11 SALARY     +85,000",
                f"BAL BDT {bal:,.2f}"
            ]
        )
    else:
        reply_raw = build_reply_4_for_3d_frontend(luno, coord, "12", "INVALID TRANSACTION", serial=serial)

    conn.commit()
    conn.close()

    record_ndc_trace(
        direction="HOST -> ATM",
        msg_class="4",
        msg_subclass="2",
        summary=f"Gateway TX Reply [Op={opcode} Serial={serial}]",
        raw_msg=reply_raw,
        parsed_fields={"serial": serial, "opcode": opcode}
    )
    return format_readable_ndc(reply_raw)


def authorize_and_execute_ndc_transaction(**kwargs) -> Dict[str, Any]:
    return {"status": "Use /ndc gateway endpoint"}
