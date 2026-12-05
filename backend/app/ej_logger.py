from datetime import datetime
from typing import List, Dict, Any, Optional
from .database import get_connection


def mask_pan(pan: str) -> str:
    clean = "".join(ch for ch in str(pan) if ch.isdigit())
    if len(clean) < 10:
        return clean
    return f"{clean[:6]}******{clean[-4:]}"


def log_ej(
    journal_line: str,
    tx_sequence: str = "0000",
    category: str = "TRANSACTION",
    severity: str = "INFO"
) -> Dict[str, Any]:
    '''
    Writes a standard NCR APTRA 40-column Electronic Journal (ejdata.log) entry
    and stores it in SQLite for live viewing and Supervisor EJ upload.
    '''
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    time_short = datetime.now().strftime("%H:%M:%S")
    formatted_line = f"[{time_short}] [{tx_sequence}] {journal_line}"

    conn = get_connection()
    cur = conn.cursor()
    cur.execute('''
        INSERT INTO electronic_journal (timestamp, tx_sequence, severity, category, journal_line)
        VALUES (?, ?, ?, ?, ?)
    ''', (now, tx_sequence, severity, category, formatted_line))
    ej_id = cur.lastrowid
    conn.commit()
    conn.close()

    return {
        "id": ej_id,
        "timestamp": now,
        "tx_sequence": tx_sequence,
        "severity": severity,
        "category": category,
        "journal_line": formatted_line
    }


def get_ej_logs(limit: int = 200) -> List[Dict[str, Any]]:
    conn = get_connection()
    cur = conn.cursor()
    cur.execute("SELECT * FROM electronic_journal ORDER BY id DESC LIMIT ?", (limit,))
    rows = [dict(r) for r in cur.fetchall()]
    conn.close()
    return list(reversed(rows))


def clear_ej_logs():
    conn = get_connection()
    cur = conn.cursor()
    cur.execute("DELETE FROM electronic_journal")
    conn.commit()
    conn.close()
    log_ej("*SUPERVISOR CLEARED ELECTRONIC JOURNAL (EJDATA.LOG)*", "SUPV", "SUPERVISOR", "WARN")


def build_thermal_receipt(
    luno: str,
    tx_type: str,
    tx_sequence: str,
    pan: str,
    cardholder_name: str,
    amount: int,
    currency: str,
    response_code: str,
    auth_code: str,
    available_balance: Optional[int] = None,
    mix: Optional[Dict[int, int]] = None,
    extra_lines: Optional[List[str]] = None
) -> Dict[str, Any]:
    '''
    Chapter 5 (Printer Data - 40-Column Receipt Printer):
    Builds a 40-column NCR thermal customer receipt and logs the corresponding EJ trace.
    '''
    now_dt = datetime.now()
    date_str = now_dt.strftime("%d/%m/%Y")
    time_str = now_dt.strftime("%H:%M:%S")
    masked = mask_pan(pan)

    status_label = "APPROVED" if response_code == "00" else f"DECLINED ({response_code})"

    lines = [
        "========================================",
        "   IT CONSULTANTS PLC / Rajon_Simulator ",  # [atm_rebrand_hide_creds]
        "       NCR APTRA ADVANCE NDC ATM        ",
        "========================================",
        f"DATE: {date_str}        TIME: {time_str}",
        f"ATM ID (LUNO): {luno:<8} STAN: {tx_sequence}",
        "----------------------------------------",
        f"CARD NUMBER : {masked}",
        f"CARDHOLDER  : {cardholder_name[:24]}",
        f"TRANSACTION : {tx_type}",
    ]

    if amount > 0:
        lines.append(f"AMOUNT      : {currency} {amount:,.2f}")

    lines.append(f"STATUS      : {status_label}")
    lines.append(f"AUTH CODE   : {auth_code}")

    if mix and sum(mix.values()) > 0:
        mix_str = f"C1:{mix.get(1,0)} C2:{mix.get(2,0)} C3:{mix.get(3,0)} C4:{mix.get(4,0)}"
        lines.append(f"NOTES MIX   : {mix_str}")

    if extra_lines:
        lines.append("----------------------------------------")
        for el in extra_lines:
            lines.append(el[:40])

    if available_balance is not None:
        lines.append("----------------------------------------")
        lines.append(f"AVAIL BAL   : {currency} {available_balance:,.2f}")

    lines.extend([
        "========================================",
        "   THANK YOU FOR BANKING WITH BAOBAB    ",
        "     PLEASE RETAIN FOR YOUR RECORDS     ",
        "========================================"
    ])

    raw_text = "\n".join(lines)
    return {
        "tx_sequence": tx_sequence,
        "timestamp": f"{date_str} {time_str}",
        "tx_type": tx_type,
        "status": status_label,
        "lines": lines,
        "raw_text": raw_text
    }
