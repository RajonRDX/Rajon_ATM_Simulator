import json
from typing import Dict, Any, List, Optional
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .database import init_db, get_connection
from .state_machine import seed_ndc_tables, get_all_states, get_all_screens, get_all_fits
from .cassette_manager import (
    get_cash_summary,
    get_cash_logs,
    replenish_or_update_cassette,
    calculate_note_mix,
    record_cash_taken,
    record_cash_retracted,
    format_ndc_supply_counters
)
from .epp_crypto import (
    get_all_keys,
    load_tmk_components,
    load_working_key_from_host,
    encrypt_pin_for_ndc
)
from .ej_logger import get_ej_logs, clear_ej_logs, log_ej, mask_pan
from .ndc_protocol import (
    get_ndc_traces,
    build_solicited_status_22,
    build_unsolicited_status_12,
    build_terminal_command_1,
    parse_incoming_central_ndc
)
from .host_connector import (
    process_ndc_gateway_frame,
    process_ndc_gateway_frame_ext,
    get_terminal_config,
    update_terminal_config,
    authorize_and_execute_ndc_transaction
)

app = FastAPI(
    title="NCR APTRA Advance NDC ATM/CRM Simulator API",
    version="3.02.01",
    description="Production-grade NCR APTRA Advance NDC ATM & Cash Dispenser Simulator"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ConnectionManager:
    def __init__(self):
        self.active_connections: List[WebSocket] = []

    async def connect(self, websocket: WebSocket):
        await websocket.accept()
        self.active_connections.append(websocket)

    def disconnect(self, websocket: WebSocket):
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)

    async def broadcast(self, event_type: str, payload: Any):
        dead = []
        message = json.dumps({"event": event_type, "data": payload})
        for conn in self.active_connections:
            try:
                await conn.send_text(message)
            except Exception:
                dead.append(conn)
        for d in dead:
            self.disconnect(d)


ws_manager = ConnectionManager()


@app.on_event("startup")
def on_startup():
    init_db()
    seed_ndc_tables()
    cfg = get_terminal_config()
    luno = cfg.get("luno", "001")
    # Fire authentic NCR APTRA Unsolicited Power-Up Message (12...A) on boot
    build_unsolicited_status_12(
        luno=luno,
        device_id_and_status="A",
        error_severity="0",
        diagnostic_status="00",
        supplies_status="1",
        summary_label="Power-Up / Cold Start Reset (APTRA Advance NDC 03.02)"
    )
    log_ej("*TERMINAL POWER-UP* NCR APTRA ADVANCE NDC 03.02 IN SERVICE", "BOOT", "SYSTEM", "INFO")


# =========================================================================
# REQUEST MODELS
# =========================================================================

class TransactionRequestModel(BaseModel):
    pan: str
    pin_clear: str
    tx_type: str
    op_code_buffer: str = "A A     "
    amount: int = 0
    new_pin: str = ""
    beneficiary_account: str = ""
    deposit_notes: Optional[Dict[str, int]] = None
    simulate_pick_reject: bool = False


class CashActionModel(BaseModel):
    pan: str
    tx_sequence: str
    amount: int
    mix: Dict[int, int]
    action: str  # "TAKEN" or "RETRACTED"


class CassetteUpdateModel(BaseModel):
    cassette_id: int
    denomination: int
    new_count: int
    currency: str = "BDT"
    status: str = "OK"


class KeyComponentLoadModel(BaseModel):
    comp1_hex: str
    comp2_hex: str


class WorkingKeyLoadModel(BaseModel):
    key_name: str
    key_value_hex: str
    is_encrypted_under_tmk: bool = False


class FaultInjectModel(BaseModel):
    device_code: str
    severity: str = "2"
    diagnostic: str = "01"
    supplies: str = "4"
    description: str


class CardCreateModel(BaseModel):
    pan: str
    cardholder_name: str
    expiry: str = "2912"
    pin_clear: str = "1234"
    balance_bdt: int = 100000


# =========================================================================
# API ENDPOINTS
# =========================================================================

@app.get("/api/bootstrap")
def api_bootstrap():
    '''Returns complete ATM state, screens, cassettes, keys, cards, EJ, and NDC traces.'''
    conn = get_connection()
    cur = conn.cursor()
    cur.execute("SELECT * FROM sandbox_cards ORDER BY pan ASC")
    cards = [dict(r) for r in cur.fetchall()]
    conn.close()

    return {
        "config": get_terminal_config(),
        "cash_summary": get_cash_summary(),
        "cash_logs": get_cash_logs(60),
        "keys": get_all_keys(),
        "states": get_all_states(),
        "screens": get_all_screens(),
        "fits": get_all_fits(),
        "cards": cards,
        "ej_logs": get_ej_logs(120),
        "ndc_traces": get_ndc_traces(80)
    }


@app.post("/api/transaction/execute")
async def api_execute_transaction(req: TransactionRequestModel):
    result = authorize_and_execute_ndc_transaction(
        pan=req.pan,
        pin_clear=req.pin_clear,
        tx_type=req.tx_type,
        op_code_buffer=req.op_code_buffer,
        amount=req.amount,
        new_pin=req.new_pin,
        beneficiary_account=req.beneficiary_account,
        deposit_notes=req.deposit_notes,
        simulate_pick_reject=req.simulate_pick_reject
    )
    await ws_manager.broadcast("TRANSACTION_EXECUTED", result)
    return result


@app.post("/api/transaction/cash-shutter-event")
async def api_cash_shutter_event(req: CashActionModel):
    cfg = get_terminal_config()
    luno = cfg.get("luno", "001")
    masked = mask_pan(req.pan)

    if req.action.upper() == "TAKEN":
        record_cash_taken(masked, req.tx_sequence, req.amount, req.mix)
        log_ej(f"NOTES TAKEN BY CUSTOMER ({cfg.get('currency_symbol', 'BDT')} {req.amount})", req.tx_sequence, "DISPENSER", "INFO")
        log_ej("*TRANSACTION END* COMPLETED NORMAL", req.tx_sequence, "TRANSACTION", "INFO")
        trace = build_solicited_status_22(
            luno=luno,
            status_descriptor="B",
            status_info="",
            summary_label=f"Ready B (Cash Taken - Tx {req.tx_sequence})"
        )
    else:
        record_cash_retracted(masked, req.tx_sequence, req.amount, req.mix)
        log_ej(f"***ALERT: CASH NOT TAKEN - SHUTTER CLOSED & NOTES RETRACTED ({req.amount})***", req.tx_sequence, "DISPENSER", "ERROR")
        trace = build_unsolicited_status_12(
            luno=luno,
            device_id_and_status="E4",  # Cash Handler Status 4 = Notes retracted to purge bin
            error_severity="2",
            diagnostic_status="04",
            supplies_status="2",
            summary_label=f"Cash Handler Retract Alert (E4) - Notes Pulled to Retract Bin (Tx {req.tx_sequence})"
        )

    payload = {
        "action": req.action.upper(),
        "ndc_trace": trace,
        "cash_summary": get_cash_summary(),
        "cash_logs": get_cash_logs(50),
        "ej_logs": get_ej_logs(100)
    }
    await ws_manager.broadcast("SHUTTER_EVENT", payload)
    return payload


@app.post("/api/amount-check")
def api_amount_check(payload: Dict[str, int]):
    amount = int(payload.get("amount", 0))
    ok, mix, reason = calculate_note_mix(amount)
    return {"ok": ok, "mix": mix, "reason": reason}


@app.post("/api/supervisor/mode")
async def api_supervisor_mode(payload: Dict[str, str]):
    mode = payload.get("service_mode", "IN_SERVICE").upper()
    cfg = update_terminal_config({"service_mode": mode})
    luno = cfg.get("luno", "001")

    if mode == "SUPERVISOR":
        log_ej("*SUPERVISOR SWITCH TURNED ON - ENTERING VDM / REPLENISH MODE*", "SUPV", "SUPERVISOR", "WARN")
        trace = build_unsolicited_status_12(
            luno=luno,
            device_id_and_status="P1",  # Sensor Status: Supervisor Mode Entry
            error_severity="0",
            diagnostic_status="01",
            supplies_status="1",
            summary_label="Sensor Status (P1): Supervisor Mode Active (Out of Service)"
        )
    elif mode == "OUT_OF_SERVICE":
        log_ej("*TERMINAL PLACED OUT OF SERVICE (SCREEN C02)*", "SUPV", "SUPERVISOR", "WARN")
        trace = build_Terminal_cmd = build_terminal_command_1(luno, "2")
    else:
        log_ej("*SUPERVISOR SWITCH OFF - TERMINAL RETURNING IN SERVICE (STATE 000)*", "SUPV", "SUPERVISOR", "INFO")
        trace = build_unsolicited_status_12(
            luno=luno,
            device_id_and_status="P0",  # Sensor Status: Supervisor Mode Exit
            error_severity="0",
            diagnostic_status="00",
            supplies_status="1",
            summary_label="Sensor Status (P0): Supervisor Mode Exit -> Ready In-Service"
        )

    await ws_manager.broadcast("SERVICE_MODE_CHANGED", {"config": cfg, "trace": trace})
    return {"config": cfg, "trace": trace}


@app.post("/api/supervisor/cassette")
async def api_update_cassette(req: CassetteUpdateModel):
    summary = replenish_or_update_cassette(
        cassette_id=req.cassette_id,
        denomination=req.denomination,
        new_count=req.new_count,
        currency=req.currency,
        status=req.status
    )
    cfg = get_terminal_config()
    counters_str = format_ndc_supply_counters()
    trace = build_solicited_status_22(
        luno=cfg.get("luno", "001"),
        status_descriptor="F",
        status_info=f"2{counters_str}",
        summary_label=f"Supply Counters Updated (Cassette #{req.cassette_id}: {req.new_count}x{req.denomination})"
    )
    log_ej(
        f"SUPERVISOR REPLENISHED CASSETTE #{req.cassette_id}: {req.new_count} NOTES x {req.denomination} {req.currency}",
        "SUPV", "SUPERVISOR", "INFO"
    )
    await ws_manager.broadcast("CASSETTE_UPDATED", summary)
    return {"cash_summary": summary, "cash_logs": get_cash_logs(50), "ndc_trace": trace}


@app.post("/api/supervisor/key-components")
async def api_load_tmk_components(req: KeyComponentLoadModel):
    try:
        res = load_tmk_components(req.comp1_hex, req.comp2_hex)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    log_ej(
        f"EPP KEY CEREMONY: TMK LOADED VIA 2 COMPONENTS. NEW TMK KCV={res['tmk_kcv']}",
        "KEY", "CRYPTO", "INFO"
    )
    return {"result": res, "keys": get_all_keys()}


@app.post("/api/supervisor/working-key")
async def api_load_working_key(req: WorkingKeyLoadModel):
    try:
        res = load_working_key_from_host(req.key_name, req.key_value_hex, req.is_encrypted_under_tmk)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))
    cfg = get_terminal_config()
    trace = build_solicited_status_22(
        luno=cfg.get("luno", "001"),
        status_descriptor="B",
        status_info=res["kcv"],
        summary_label=f"Extended Encryption Key Change ({req.key_name}) Accepted - KCV={res['kcv']}"
    )
    log_ej(
        f"NDC KEY CHANGE: {req.key_name} UPDATED (KCV={res['kcv']})",
        "KEY", "CRYPTO", "INFO"
    )
    return {"result": res, "keys": get_all_keys(), "ndc_trace": trace}


@app.post("/api/supervisor/fault-inject")
async def api_inject_fault(req: FaultInjectModel):
    cfg = get_terminal_config()
    trace = build_unsolicited_status_12(
        luno=cfg.get("luno", "001"),
        device_id_and_status=req.device_code,
        error_severity=req.severity,
        diagnostic_status=req.diagnostic,
        supplies_status=req.supplies,
        summary_label=req.description
    )
    log_ej(f"HARDWARE FAULT INJECTED [{req.device_code}]: {req.description}", "FAULT", "HARDWARE", "ERROR")
    await ws_manager.broadcast("FAULT_INJECTED", trace)
    return {"trace": trace, "ej_logs": get_ej_logs(100)}


@app.post("/api/supervisor/config")
def api_update_config(payload: Dict[str, Any]):
    cfg = update_terminal_config(payload)
    log_ej(f"TERMINAL NETWORK/HOST CONFIG UPDATED: MODE={cfg['connection_mode']} HOST={cfg['host_ip']}:{cfg['host_port']}", "CFG", "SUPERVISOR", "INFO")
    return cfg


@app.post("/api/cards/create")
def api_create_card(req: CardCreateModel):
    conn = get_connection()
    cur = conn.cursor()
    track1 = f"%B{req.pan}^{req.cardholder_name.upper()}^{req.expiry}2010000000000?"
    track2 = f";{req.pan}={req.expiry}201123400000?"
    acct = f"001020{req.pan[-7:]}"
    cur.execute('''
        INSERT OR REPLACE INTO sandbox_cards VALUES (?, ?, ?, '201', ?, '4821', ?, ?, ?, ?, 'ACTIVE', 0)
    ''', (req.pan, req.cardholder_name.upper(), req.expiry, req.pin_clear, track1, track2, acct, req.balance_bdt))
    conn.commit()
    cur.execute("SELECT * FROM sandbox_cards ORDER BY pan ASC")
    cards = [dict(r) for r in cur.fetchall()]
    conn.close()
    log_ej(f"VIRTUAL WALLET CARD ADDED: {mask_pan(req.pan)} ({req.cardholder_name})", "CARD", "SUPERVISOR", "INFO")
    return {"cards": cards}


@app.post("/api/cards/reset/{pan}")
def api_reset_card(pan: str):
    conn = get_connection()
    cur = conn.cursor()
    cur.execute("UPDATE sandbox_cards SET status = 'ACTIVE', bad_pin_tries = 0 WHERE pan = ?", (pan,))
    conn.commit()
    cur.execute("SELECT * FROM sandbox_cards ORDER BY pan ASC")
    cards = [dict(r) for r in cur.fetchall()]
    conn.close()
    log_ej(f"SUPERVISOR RETRIEVED CARD FROM CAPTURE BIN: {mask_pan(pan)}", "CARD", "SUPERVISOR", "INFO")
    return {"cards": cards}


@app.delete("/api/ej/clear")
def api_clear_ej():
    clear_ej_logs()
    return {"ej_logs": get_ej_logs(50)}


@app.post("/api/ndc/host-command")
async def api_receive_host_command(payload: Dict[str, str]):
    '''
    Allows your external Baobab Host Simulator to push raw NDC Terminal Commands ('1'),
    Customisation Downloads ('3'), or Transaction Replies ('4') directly to the ATM!
    '''
    raw_ndc = payload.get("raw_ndc", "")
    parsed = parse_incoming_central_ndc(raw_ndc)
    cfg = get_terminal_config()
    luno = cfg.get("luno", "001")

    reply_trace = None
    if parsed.get("class") == "1":
        cmd = parsed.get("command_code")
        if cmd == "1":
            update_terminal_config({"service_mode": "IN_SERVICE"})
            reply_trace = build_solicited_status_22(luno, "B", "", "Ready B (Go In-Service Ack)")
        elif cmd == "2":
            update_terminal_config({"service_mode": "OUT_OF_SERVICE"})
            reply_trace = build_solicited_status_22(luno, "B", "", "Ready B (Go Out-of-Service Ack)")
        elif cmd == "4":
            counters = format_ndc_supply_counters()
            reply_trace = build_solicited_status_22(luno, "F", f"2{counters}", "Solicited Supply Counters (F2)")
        elif cmd == "3":
            reply_trace = build_solicited_status_22(luno, "F", "158890001030201", "Solicited Config Info (F1)")

    await ws_manager.broadcast("HOST_COMMAND_RECEIVED", {"parsed": parsed, "reply": reply_trace})
    return {"parsed": parsed, "reply": reply_trace, "config": get_terminal_config()}


@app.websocket("/ws/atm")
async def websocket_atm(websocket: WebSocket):
    await ws_manager.connect(websocket)
    try:
        while True:
            data = await websocket.receive_text()
            if data == "ping":
                await websocket.send_text(json.dumps({"event": "pong"}))
    except WebSocketDisconnect:
        ws_manager.disconnect(websocket)


class NdcGatewayPayload(BaseModel):
    ndc: str
    atm_id: Optional[str] = None
    luno: Optional[str] = None
    emv_de55: Optional[str] = None
    emv_apdu_log: Optional[List[Dict[str, Any]]] = None


# [atm_modern_suite] Render & Netlify Keep-Alive Health / Ping Endpoints
import time as _ka_time
from datetime import datetime as _ka_dt, timezone as _ka_tz

_BOOT_TS = _ka_time.monotonic()


@app.api_route("/health", methods=["GET", "HEAD"])
def api_health():
    return {
        "status": "UP",
        "service": "NCR APTRA Advance NDC Gateway",
        "uptime_sec": int(_ka_time.monotonic() - _BOOT_TS),
        "utc": _ka_dt.now(_ka_tz.utc).isoformat()
    }


@app.api_route("/ping", methods=["GET", "HEAD"])
def api_ping():
    return {"pong": True, "uptime_sec": int(_ka_time.monotonic() - _BOOT_TS)}


@app.post("/ndc")
async def api_ndc_gateway(payload: NdcGatewayPayload):
    """
    Standard HTTP-to-NDC Gateway endpoint expected by Q-CASH 3D Frontend (`HttpHost.send`).
    Accepts `{"ndc": "11<FS>001<FS>...", "atm_id": ..., "emv_de55": ...}` and returns `{"ndc": ..., "emv": ...}`.
    """
    meta = {
        "atm_id": payload.atm_id,
        "luno": payload.luno,
        "emv_de55": payload.emv_de55,
        "emv_apdu_log": payload.emv_apdu_log,
    }
    res = process_ndc_gateway_frame_ext(payload.ndc, meta=meta)
    reply_ndc = res.get("ndc")
    await ws_manager.broadcast("NDC_GATEWAY_FRAME", {"request": payload.ndc, "reply": reply_ndc, "emv": res.get("emv")})
    return {"ndc": reply_ndc, "emv": res.get("emv")}
