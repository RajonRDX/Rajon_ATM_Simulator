import json
from datetime import datetime
from typing import Dict, Any, List, Optional
from .database import get_connection
from .epp_crypto import generate_ansi_x919_mac

FS = "\x1c"  # Field Separator (0x1C)
GS = "\x1d"  # Group Separator (0x1D)
RS = "\x1e"  # Record Separator (0x1E)
FF = "\x0c"
SI = "\x0f"
SO = "\x0e"
ESC = "\x1b"


def format_readable_ndc(raw_msg: str) -> str:
    return (
        raw_msg
        .replace(FS, "<FS>")
        .replace(GS, "<GS>")
        .replace(RS, "<RS>")
        .replace(FF, "<FF>")
        .replace(SI, "<SI>")
        .replace(SO, "<SO>")
        .replace(ESC, "<ESC>")
    )


def from_readable_ndc(readable_msg: str) -> str:
    return (
        readable_msg
        .replace("<FS>", FS)
        .replace("<GS>", GS)
        .replace("<RS>", RS)
        .replace("<FF>", FF)
        .replace("<SI>", SI)
        .replace("<SO>", SO)
        .replace("<ESC>", ESC)
    )


def to_tcp_framed_bytes(raw_msg: str) -> bytes:
    payload = raw_msg.encode("latin-1", errors="ignore")
    length_header = len(payload).to_bytes(2, byteorder="big")
    return length_header + payload


def encode_update_dict(u: Dict[str, str]) -> str:
    return ";".join(f"{k}={str(v).replace(';', ',')}" for k, v in u.items())


def record_ndc_trace(
    direction: str,
    msg_class: str,
    msg_subclass: str,
    summary: str,
    raw_msg: str,
    parsed_fields: Dict[str, Any]
) -> Dict[str, Any]:
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
    framed_hex = to_tcp_framed_bytes(raw_msg).hex().upper()
    readable_ascii = format_readable_ndc(raw_msg)

    conn = get_connection()
    cur = conn.cursor()
    cur.execute('''
        INSERT INTO ndc_packet_trace (
            timestamp, direction, msg_class, msg_subclass,
            summary, raw_ascii, raw_hex, parsed_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ''', (
        now, direction, msg_class, msg_subclass,
        summary, readable_ascii, framed_hex, json.dumps(parsed_fields)
    ))
    trace_id = cur.lastrowid
    conn.commit()
    conn.close()

    return {
        "id": trace_id,
        "timestamp": now,
        "direction": direction,
        "msg_class": msg_class,
        "msg_subclass": msg_subclass,
        "summary": summary,
        "raw_ascii": readable_ascii,
        "raw_hex": framed_hex,
        "parsed": parsed_fields
    }


def get_ndc_traces(limit: int = 100) -> List[Dict[str, Any]]:
    conn = get_connection()
    cur = conn.cursor()
    cur.execute("SELECT * FROM ndc_packet_trace ORDER BY id DESC LIMIT ?", (limit,))
    rows = []
    for r in cur.fetchall():
        d = dict(r)
        try:
            d["parsed"] = json.loads(d.pop("parsed_json", "{}"))
        except Exception:
            d["parsed"] = {}
        rows.append(d)
    conn.close()
    return rows


def parse_terminal_ndc_message(raw_msg: str) -> Dict[str, Any]:
    '''
    Parses incoming Terminal -> Host NDC messages ('11' TxReq, '22' Status, '12' Unsolicited).
    '''
    clean = from_readable_ndc(raw_msg)
    f = clean.split(FS)
    msg_type = f[0] if f else ""

    if msg_type == "11" and len(f) >= 12:
        import re as _re
        track2 = f[4]
        is_tek = track2.startswith("TEK1:")
        pan = ""
        if "=" in track2 and not is_tek:
            pan = track2.lstrip(";").split("=")[0]
        buf_b = f[9]
        buf_c = f[10]
        icc_raw = ""
        emv_de55 = ""
        entry_mode = ""
        for _cand in f[11:]:
            if (_cand or "").startswith("ICC="):
                icc_raw = _cand
                m_icc = _re.search(r"ICC=([0-9A-Fa-f]*)", _cand)
                if m_icc:
                    emv_de55 = m_icc.group(1).upper()
                m_em = _re.search(r"EM=([0-9A-Za-z]{2,3})", _cand)
                if m_em:
                    entry_mode = m_em.group(1)
                break
        if not emv_de55:
            m_emv = _re.search(r"EMV=([0-9A-Fa-f]+)", buf_c)
            if m_emv:
                emv_de55 = m_emv.group(1).upper()
        acct_m = _re.search(r"ACCT=(\d{2})", buf_c)
        dep_m = _re.search(r"DEP=([^;]+)", buf_c)
        cst_m = _re.search(r"(?:CST|CAS)=([^;]+)", buf_c)
        return {
            "msg_type": "11",
            "luno": f[1],
            "coord": (f[3] or "0A")[1:2],
            "track2": track2,
            "is_tek_encrypted": is_tek,
            "pan": pan,
            "opcode": (f[6] or "").strip()[:2],
            "opcode_raw": f[6],
            "amount_minor": int(f[7] or "0") if (f[7] or "").isdigit() else 0,
            "pin_buf": f[8],
            "buf_b": buf_b,
            "buf_c": buf_c,
            "acct_type": acct_m.group(1) if acct_m else "",
            "dep_notes": dep_m.group(1) if dep_m else "",
            "cassette_status": cst_m.group(1) if cst_m else "",
            "icc_raw": icc_raw,
            "emv_de55": emv_de55,
            "entry_mode": entry_mode,
            "raw_clean": clean
        }
    elif msg_type == "22":
        import re as _re
        info = f[4] if len(f) > 4 else ""
        rev_m = _re.search(r"REV=(\d{4})", info)
        emv_m = _re.search(r"EMV=([0-9A-Fa-f]+)", info)
        return {
            "msg_type": "22",
            "luno": f[1] if len(f) > 1 else "001",
            "descriptor": f[3] if len(f) > 3 else "",
            "info": info,
            "rev_serial": rev_m.group(1) if rev_m else "",
            "emv_reversal_hex": emv_m.group(1).upper() if emv_m else "",
            "raw_clean": clean
        }
    elif msg_type == "12":
        return {
            "msg_type": "12",
            "luno": f[1] if len(f) > 1 else "001",
            "device": f[3] if len(f) > 3 else "",
            "severity": f[4] if len(f) > 4 else "0",
            "diag": f[5] if len(f) > 5 else "00",
            "supplies": f[6] if len(f) > 6 else "1",
            "raw_clean": clean
        }
    return {"msg_type": msg_type, "raw_parts": f, "raw_clean": clean}


def build_reply_4_for_3d_frontend(
    luno: str,
    coord: str,
    rc: str,
    msg: str,
    notes: List[int] = None,
    serial: str = "0001",
    func: str = "3",
    bal: Optional[int] = None,
    card_flag: str = "0",
    receipt_lines: Optional[List[str]] = None
) -> str:
    '''
    Builds an exact NDC Function Command ('4') formatted for the 3D ATM frontend parser
    (with RC=xx;MSG=yy;BAL=zz in Field 6 and GS-separated receipt lines in Field 8 + ANSI X9.19 MAC).
    '''
    notes = notes or [0, 0, 0, 0]
    ok = rc == "00"
    next_state = "009" if ok else "050"
    screen = "050" if ok else "051"
    update_map: Dict[str, str] = {"RC": rc, "MSG": msg}
    if bal is not None:
        update_map["BAL"] = str(bal)

    receipt_lines = receipt_lines or []
    printer_flag = "1" if len(receipt_lines) > 0 else "0"
    receipt_joined = GS.join(receipt_lines)

    fields = [
        "4",
        luno.zfill(3),
        "",
        next_state,
        "".join(f"{int(n):02d}" for n in notes[:4]),
        f"{serial.zfill(4)}{func}{screen}",
        encode_update_dict(update_map),
        f"{coord or 'A'}{card_flag}",
        f"{printer_flag}{receipt_joined}"
    ]
    body = FS.join(fields)
    mac = generate_ansi_x919_mac(body)
    return f"{body}{FS}{mac}"


def build_transaction_request_11(
    luno: str,
    tx_sequence: str,
    top_of_form: str,
    msg_coord_num: str,
    track2: str,
    track3: str,
    op_code_buffer: str,
    amount_cents_or_units: int,
    pin_block_hex: str,
    buffer_b: str = "",
    buffer_c: str = "",
    last_tx_status: str = "20000100000000",
    amount_digits: int = 12,
    include_mac: bool = True
) -> Dict[str, Any]:
    op_code_padded = (op_code_buffer or "").ljust(8, " ")[:8]
    amt_str = f"{int(amount_cents_or_units):0{amount_digits}d}"
    fields = [
        "11",
        luno.zfill(3),
        "",
        f"{top_of_form}{msg_coord_num}",
        track2,
        track3,
        op_code_padded,
        amt_str,
        pin_block_hex[:16],
        buffer_b,
        buffer_c,
        f"2{last_tx_status}"
    ]
    body = FS.join(fields)
    mac_val = generate_ansi_x919_mac(body) if include_mac else ""
    raw_msg = f"{body}{FS}{mac_val}" if include_mac else body
    return record_ndc_trace(
        direction="ATM -> HOST",
        msg_class="1",
        msg_subclass="1",
        summary=f"NDC 11 TxRequest [OpCode='{op_code_padded}' Amt={amt_str}]",
        raw_msg=raw_msg,
        parsed_fields={"luno": luno, "opcode": op_code_padded, "amount": amt_str}
    )


def build_solicited_status_22(
    luno: str,
    status_descriptor: str = "B",
    status_info: str = "",
    summary_label: str = "Ready"
) -> Dict[str, Any]:
    parts = ["22", luno.zfill(3), "", status_descriptor, status_info]
    body = FS.join(parts)
    mac_val = generate_ansi_x919_mac(body)
    raw_msg = f"{body}{FS}{mac_val}"
    return record_ndc_trace(
        direction="ATM -> HOST",
        msg_class="2",
        msg_subclass="2",
        summary=f"NDC 22 Status [{status_descriptor}] - {summary_label}",
        raw_msg=raw_msg,
        parsed_fields={"descriptor": status_descriptor, "info": status_info}
    )


def build_unsolicited_status_12(
    luno: str,
    device_id_and_status: str,
    error_severity: str = "0",
    diagnostic_status: str = "00",
    supplies_status: str = "1",
    summary_label: str = "Unsolicited Device Status"
) -> Dict[str, Any]:
    body = FS.join(["12", luno.zfill(3), "", device_id_and_status, error_severity, diagnostic_status, supplies_status])
    mac_val = generate_ansi_x919_mac(body)
    raw_msg = f"{body}{FS}{mac_val}"
    return record_ndc_trace(
        direction="ATM -> HOST",
        msg_class="1",
        msg_subclass="2",
        summary=f"NDC 12 Unsolicited [{device_id_and_status}] - {summary_label}",
        raw_msg=raw_msg,
        parsed_fields={"device": device_id_and_status, "severity": error_severity}
    )


def build_terminal_command_1(luno: str, command_code: str, modifier: str = "") -> Dict[str, Any]:
    body = FS.join(["1", luno.zfill(3), "", f"{command_code}{modifier}"])
    mac_val = generate_ansi_x919_mac(body)
    raw_msg = f"{body}{FS}{mac_val}"
    return record_ndc_trace(
        direction="HOST -> ATM",
        msg_class="1",
        msg_subclass=command_code,
        summary=f"NDC 1 Terminal Command [{command_code}]",
        raw_msg=raw_msg,
        parsed_fields={"command_code": command_code}
    )


def parse_incoming_central_ndc(raw_msg: str) -> Dict[str, Any]:
    clean = from_readable_ndc(raw_msg)
    parts = clean.split(FS)
    msg_class = parts[0][0] if parts and parts[0] else ""
    return {"class": msg_class, "raw_parts": parts}
