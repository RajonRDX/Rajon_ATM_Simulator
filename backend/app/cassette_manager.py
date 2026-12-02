from typing import Dict, Any, List, Optional, Tuple
from datetime import datetime
from .database import get_connection


def get_cassettes() -> List[Dict[str, Any]]:
    conn = get_connection()
    cur = conn.cursor()
    cur.execute("SELECT * FROM cassettes ORDER BY cassette_id ASC")
    rows = [dict(r) for r in cur.fetchall()]
    conn.close()
    for r in rows:
        r["total_value"] = r["current_count"] * r["denomination"]
        # Calculate NDC Supply Status code (Chapter 9 Table 9-11: 1=No new state/OK, 2=Good, 3=Media Low, 4=Media Out)
        if r["cassette_type"] in (1, 2, 3, 4):
            if r["current_count"] <= 0:
                r["ndc_supply_code"] = "4"  # Media Out
                r["status"] = "EMPTY"
            elif r["current_count"] <= r["low_threshold"]:
                r["ndc_supply_code"] = "3"  # Media Low
                r["status"] = "LOW"
            else:
                r["ndc_supply_code"] = "1"  # Good / OK
                if r["status"] in ("EMPTY", "LOW"):
                    r["status"] = "OK"
        else:
            r["ndc_supply_code"] = "1"
    return rows


def get_cash_summary() -> Dict[str, Any]:
    cassettes = get_cassettes()
    dispense_cassettes = [c for c in cassettes if c["cassette_type"] in (1, 2, 3, 4)]
    total_notes = sum(c["current_count"] for c in dispense_cassettes)
    total_cash = sum(c["total_value"] for c in dispense_cassettes)
    total_dispensed_notes = sum(c["dispensed_count"] for c in dispense_cassettes)
    total_rejected = sum(c["rejected_count"] for c in dispense_cassettes)
    total_retracted = sum(c["retracted_count"] for c in dispense_cassettes)
    return {
        "cassettes": cassettes,
        "total_notes_remaining": total_notes,
        "total_cash_remaining": total_cash,
        "total_dispensed_notes": total_dispensed_notes,
        "total_rejected_notes": total_rejected,
        "total_retracted_notes": total_retracted,
    }


def calculate_note_mix(amount: int) -> Tuple[bool, Dict[int, int], str]:
    '''
    Chapter 2 (G - Amount Check State & DCCMT) & Chapter 10 (Transaction Reply):
    Calculates the optimal note mix across Cassettes 1 to 4 using dynamic programming / greedy fallback.
    Enforces the NCR APTRA 50-note maximum bunch limit (Page 2-24 Table 2-12).
    Returns (success, {cassette_type: note_count}, error_reason)
    '''
    if amount <= 0:
        return False, {1: 0, 2: 0, 3: 0, 4: 0}, "Amount entered = 0"

    cassettes = [
        c for c in get_cassettes()
        if c["cassette_type"] in (1, 2, 3, 4) and c["status"] not in ("FATAL", "EMPTY", "DISABLED") and c["current_count"] > 0
    ]

    if not cassettes:
        return False, {1: 0, 2: 0, 3: 0, 4: 0}, "Cash Handler device error or all cassettes empty"

    # Sort cassettes by denomination descending, then by highest remaining count
    cassettes_sorted = sorted(cassettes, key=lambda x: (x["denomination"], x["current_count"]), reverse=True)

    remaining = amount
    mix = {1: 0, 2: 0, 3: 0, 4: 0}

    for c in cassettes_sorted:
        denom = c["denomination"]
        avail = c["current_count"]
        c_type = c["cassette_type"]
        if denom <= 0 or remaining < denom:
            continue
        needed = remaining // denom
        take = min(needed, avail)
        if take > 0:
            mix[c_type] = take
            remaining -= take * denom

    total_notes = sum(mix.values())
    if remaining != 0:
        min_denom = min(c["denomination"] for c in cassettes)
        return (
            False,
            {1: 0, 2: 0, 3: 0, 4: 0},
            f"Amount {amount} cannot be satisfied from available cassette denominations (Min: {min_denom})"
        )

    if total_notes > 50:
        return (
            False,
            {1: 0, 2: 0, 3: 0, 4: 0},
            f"More than 50 notes required ({total_notes} notes). Max bunch capacity is 50 notes."
        )

    return True, mix, "OK"


def execute_dispense(
    mix: Dict[int, int],
    card_masked: str,
    tx_sequence: str,
    simulate_pick_reject: bool = False
) -> Dict[str, Any]:
    '''
    Deducts dispensed notes from Cassettes 1-4 and logs the physical movement in cassette_cash_log.
    Also builds the 3D visual bill stack breakdown for the frontend animation.
    '''
    conn = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    cassettes = {c["cassette_type"]: c for c in get_cassettes()}
    total_amount = 0
    bills_visual = []

    for c_type in (1, 2, 3, 4):
        count = int(mix.get(c_type, 0))
        if count <= 0:
            continue
        c_info = cassettes.get(c_type)
        if not c_info:
            continue
        denom = c_info["denomination"]
        total_amount += count * denom
        reject_add = 1 if (simulate_pick_reject and count > 0 and c_type == 1) else 0
        total_deducted = count + reject_add

        cur.execute('''
            UPDATE cassettes
            SET current_count = MAX(0, current_count - ?),
                dispensed_count = dispensed_count + ?,
                rejected_count = rejected_count + ?,
                updated_at = ?
            WHERE cassette_type = ?
        ''', (total_deducted, count, reject_add, now, c_type))

        for _ in range(count):
            bills_visual.append({
                "cassette_type": c_type,
                "denomination": denom,
                "currency": c_info["currency"]
            })

    ndc_dispense_field = f"{mix.get(1,0):02d}{mix.get(2,0):02d}{mix.get(3,0):02d}{mix.get(4,0):02d}"

    cur.execute('''
        INSERT INTO cassette_cash_log (
            timestamp, event_type, card_masked, tx_sequence, amount,
            c1_notes, c2_notes, c3_notes, c4_notes, status, details
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ''', (
        now, "DISPENSE_PRESENTED", card_masked, tx_sequence, total_amount,
        mix.get(1, 0), mix.get(2, 0), mix.get(3, 0), mix.get(4, 0),
        "PRESENTED_AT_SHUTTER",
        f"NDC Dispense Map [{ndc_dispense_field}] - Total {len(bills_visual)} notes presented"
    ))

    conn.commit()
    conn.close()

    return {
        "amount": total_amount,
        "mix": mix,
        "ndc_dispense_field": ndc_dispense_field,
        "total_notes": len(bills_visual),
        "bills_visual": bills_visual,
        "timestamp": now
    }


def record_cash_taken(card_masked: str, tx_sequence: str, amount: int, mix: Dict[int, int]):
    conn = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    cur.execute('''
        INSERT INTO cassette_cash_log (
            timestamp, event_type, card_masked, tx_sequence, amount,
            c1_notes, c2_notes, c3_notes, c4_notes, status, details
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ''', (
        now, "NOTES_TAKEN", card_masked, tx_sequence, amount,
        mix.get(1, 0), mix.get(2, 0), mix.get(3, 0), mix.get(4, 0),
        "COMPLETED_GOOD",
        "Customer took cash from shutter before Timer 02/Retract expiry"
    ))
    conn.commit()
    conn.close()


def record_cash_retracted(card_masked: str, tx_sequence: str, amount: int, mix: Dict[int, int]):
    '''
    Chapter 9 (Cash Handler Status - Unsolicited/Solicited Retract):
    If customer does not take presented notes before timeout, shutter closes and pulls notes into Retract bin.
    '''
    conn = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    for c_type, count in mix.items():
        if count > 0:
            cur.execute('''
                UPDATE cassettes
                SET retracted_count = retracted_count + ?, updated_at = ?
                WHERE cassette_type = ?
            ''', (count, now, int(c_type)))

    cur.execute('''
        INSERT INTO cassette_cash_log (
            timestamp, event_type, card_masked, tx_sequence, amount,
            c1_notes, c2_notes, c3_notes, c4_notes, status, details
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ''', (
        now, "CASH_RETRACTED", card_masked, tx_sequence, amount,
        mix.get(1, 0), mix.get(2, 0), mix.get(3, 0), mix.get(4, 0),
        "RETRACTED_TO_PURGE_BIN",
        "ALERT: Timer expired! Shutter closed & notes retracted to Purge Bin (NDC Unsolicited 22 E Status)"
    ))
    conn.commit()
    conn.close()


def record_bna_deposit(card_masked: str, tx_sequence: str, note_breakdown: Dict[str, int]) -> int:
    '''
    Chapter 2 (State '>' Cash Accept State):
    Records BNA/CRM cash deposit into Cassette 5 (BNA Vault) and logs note breakdown.
    '''
    conn = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    total_notes = sum(int(v) for v in note_breakdown.values())
    total_amount = sum(int(denom) * int(cnt) for denom, cnt in note_breakdown.items())

    cur.execute('''
        UPDATE cassettes
        SET current_count = current_count + ?,
            deposited_count = deposited_count + ?,
            updated_at = ?
        WHERE cassette_id = 5
    ''', (total_notes, total_notes, now))

    cur.execute('''
        INSERT INTO cassette_cash_log (
            timestamp, event_type, card_masked, tx_sequence, amount,
            c1_notes, c2_notes, c3_notes, c4_notes, status, details
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ''', (
        now, "BNA_CASH_DEPOSIT", card_masked, tx_sequence, total_amount,
        int(note_breakdown.get("1000", 0)),
        int(note_breakdown.get("500", 0)),
        int(note_breakdown.get("100", 0)),
        0,
        "VAULTED",
        f"BNA Vaulted {total_notes} notes: {note_breakdown}"
    ))
    conn.commit()
    conn.close()
    return total_amount


def replenish_or_update_cassette(
    cassette_id: int,
    denomination: int,
    new_count: int,
    currency: str = "BDT",
    status: str = "OK"
) -> Dict[str, Any]:
    '''
    Supervisor Mode Replenish Menu (Chapter 3 & 6):
    Allows configuring denomination and reloading physical note counts.
    '''
    conn = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    cur.execute('''
        UPDATE cassettes
        SET denomination = ?, initial_count = ?, current_count = ?,
            dispensed_count = 0, rejected_count = 0, retracted_count = 0,
            currency = ?, status = ?, updated_at = ?
        WHERE cassette_id = ?
    ''', (denomination, new_count, new_count, currency, status, now, cassette_id))

    cur.execute('''
        INSERT INTO cassette_cash_log (
            timestamp, event_type, card_masked, tx_sequence, amount,
            c1_notes, c2_notes, c3_notes, c4_notes, status, details
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ''', (
        now, "SUPERVISOR_REPLENISH", "SUPERVISOR", "SUPV", denomination * new_count,
        new_count if cassette_id == 1 else 0,
        new_count if cassette_id == 2 else 0,
        new_count if cassette_id == 3 else 0,
        new_count if cassette_id == 4 else 0,
        "REPLENISHED",
        f"Supervisor set Cassette #{cassette_id} to {new_count} notes x {denomination} {currency} ({status})"
    ))
    conn.commit()
    conn.close()
    return get_cash_summary()


def get_cash_logs(limit: int = 100) -> List[Dict[str, Any]]:
    conn = get_connection()
    cur = conn.cursor()
    cur.execute("SELECT * FROM cassette_cash_log ORDER BY id DESC LIMIT ?", (limit,))
    rows = [dict(r) for r in cur.fetchall()]
    conn.close()
    return rows


def format_ndc_supply_counters() -> str:
    '''
    Chapter 9 (Table 9-19: Send Supply Counters Response - Solicited Status Sub-field g):
    Formats the 5-digit note counters for Cassettes 1-4 (Notes in cassette, Notes rejected, Notes dispensed, Last tx).
    '''
    cassettes = {c["cassette_type"]: c for c in get_cassettes()}
    parts = []
    for c_type in (1, 2, 3, 4):
        c = cassettes.get(c_type, {})
        curr = f"{c.get('current_count', 0):05d}"
        rej = f"{c.get('rejected_count', 0):05d}"
        disp = f"{c.get('dispensed_count', 0):05d}"
        last = "00000"
        parts.append(f"{curr}{rej}{disp}{last}")
    return "".join(parts)
