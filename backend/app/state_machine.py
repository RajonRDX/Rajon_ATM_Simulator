import json
from datetime import datetime
from typing import Dict, Any, List, Optional
from .database import get_connection
from .cassette_manager import calculate_note_mix, get_cassettes
from .ej_logger import log_ej, mask_pan


def seed_ndc_tables():
    '''
    Seeds authentic Chapter 2 State Tables, Chapter 3 Customer & Reserved Screens,
    and Chapter 8 FIT records from the NCR APTRA Advance NDC Reference Manual.
    '''
    conn = get_connection()
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    # 1. Seed Chapter 8 FITs (Financial Institution Tables)
    cur.execute("SELECT COUNT(*) as cnt FROM ndc_fits")
    if cur.fetchone()["cnt"] == 0:
        fits = [
            ("FIT_001", "Rajon_Simulator / Baobab Visa Debit", "453201", "01", 4, 4, "REMOTE_DES", 0, now),  # [atm_rebrand_hide_creds]
            ("FIT_002", "Mastercard Domestic Debit", "541275", "01", 4, 4, "REMOTE_DES", 0, now),
            ("FIT_003", "Default Multi-Bank Network", "411111", "01", 4, 4, "REMOTE_DES", 0, now),
        ]
        cur.executemany("INSERT INTO ndc_fits VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", fits)

    # 2. Seed Chapter 3 Customer & Reserved Screens (32x16 Grid + FDK mappings + Graphic Refs G00-G06)
    cur.execute("SELECT COUNT(*) as cnt FROM ndc_screens")
    if cur.fetchone()["cnt"] == 0:
        screens = [
            (
                "001", "Welcome / Idle Card Insert (State 000)",
                "<FF><SI>BDPLEASE INSERT YOUR CARD<SI>DFWELCOME TO IT CONSULTANTS PLC<ESC>P2000<ESC>\\\\",
                json.dumps([
                    "IT CONSULTANTS PLC - Rajon_Simulator ATM",
                    "APTRA ADVANCE NDC 03.02 TERMINAL",
                    "",
                    "PLEASE INSERT YOUR DEBIT OR EMV CARD",
                    "INTO THE FLASHING GREEN SLOT BELOW"
                ]),
                json.dumps({"A": "", "B": "", "C": "", "D": "", "F": "", "G": "", "H": "", "I": ""}),
                "G00_INSERT_CARD", 0, now
            ),
            (
                "002", "PIN Entry Prompt (State 001 - State B)",
                "<FF><SI>CDPLEASE ENTER YOUR SECRET PIN<SI>GFAND PRESS ENTER OR FDK A<ESC>P2001<ESC>\\\\",
                json.dumps([
                    "SECURITY VERification",
                    "PLEASE ENTER YOUR 4-DIGIT PIN",
                    "ON THE ENCRYPTING PIN PAD (EPP)",
                    "",
                    "PRESS [ENTER] WHEN FINISHED"
                ]),
                json.dumps({"A": "CONFIRM PIN", "B": "", "C": "", "D": "CANCEL", "F": "", "G": "", "H": "", "I": ""}),
                "G01_PRESS_KEY", 0, now
            ),
            (
                "003", "Main Transaction Selection Menu (State 003 - State Y)",
                "<FF><SI>BCPLEASE SELECT YOUR TRANSACTION",
                json.dumps([
                    "SELECT REQUIRED BANKING SERVICE",
                    "PRESS SIDE FUNCTION KEY (FDK) OR TOUCH"
                ]),
                json.dumps({
                    "A": "CASH WITHDRAWAL",
                    "B": "FAST CASH",
                    "C": "BALANCE INQUIRY",
                    "D": "MINI STATEMENT",
                    "F": "PIN CHANGE",
                    "G": "CASH DEPOSIT (CRM)",
                    "H": "FUND TRANSFER",
                    "I": "EXIT / EJECT CARD"
                }),
                "MENU_MAIN", 0, now
            ),
            (
                "004", "Fast Cash Amount Selection (State 004 - State X)",
                "<FF><SI>BCSELECT FAST CASH AMOUNT (BDT)",
                json.dumps([
                    "FAST CASH - INSTANT DISPENSE",
                    "SELECT AN AMOUNT BELOW (BDT)"
                ]),
                json.dumps({
                    "A": "BDT 500",
                    "B": "BDT 1,000",
                    "C": "BDT 2,000",
                    "D": "BDT 5,000",
                    "F": "BDT 3,000",
                    "G": "BDT 10,000",
                    "H": "BDT 20,000",
                    "I": "OTHER AMOUNT"
                }),
                "MENU_FAST_CASH", 0, now
            ),
            (
                "005", "Custom Amount Entry (State 005 - State F)",
                "<FF><SI>CCENTER WITHDRAWAL AMOUNT (MULTIPLES OF 100/500)",
                json.dumps([
                    "CASH WITHDRAWAL AMOUNT ENTRY",
                    "ENTER AMOUNT IN MULTIPLES OF BDT 100 / 500",
                    "MAX 50 NOTES PER TRANSACTION"
                ]),
                json.dumps({
                    "A": "CONFIRM AMOUNT",
                    "B": "CLEAR / RE-ENTER",
                    "C": "",
                    "D": "MAIN MENU",
                    "F": "", "G": "", "H": "", "I": ""
                }),
                "G01_PRESS_KEY", 0, now
            ),
            (
                "006", "Amount Check Failed Error (State 006 - State G False)",
                "<FF><SI>CDINVALID AMOUNT OR DENOMINATION UNAVAILABLE",
                json.dumps([
                    "AMOUNT CHECK FAILED (STATE G / DCCMT)",
                    "THE ENTERED AMOUNT CANNOT BE DISPENSED",
                    "FROM AVAILABLE CASSETTE DENOMINATIONS",
                    "OR EXCEEDS 50 NOTES LIMIT."
                ]),
                json.dumps({
                    "A": "RE-ENTER AMOUNT",
                    "B": "FAST CASH",
                    "C": "",
                    "D": "CANCEL TX",
                    "F": "", "G": "", "H": "", "I": ""
                }),
                "ERROR_AMOUNT", 0, now
            ),
            (
                "007", "Customer-Selectable PIN Change - First Entry (State 007 - State b)",
                "<FF><SI>CDENTER YOUR NEW 4-DIGIT PIN",
                json.dumps([
                    "CUSTOMER-SELECTABLE PIN (STATE b)",
                    "PLEASE ENTER YOUR NEW 4-DIGIT PIN",
                    "USING THE PIN PAD AND PRESS ENTER"
                ]),
                json.dumps({
                    "A": "CONFIRM NEW PIN",
                    "B": "", "C": "",
                    "D": "CANCEL",
                    "F": "", "G": "", "H": "", "I": ""
                }),
                "G01_PRESS_KEY", 0, now
            ),
            (
                "008", "BNA / CRM Cash Deposit Escrow (State 010 - State >)",
                "<FF><SI>CDPLEASE INSERT BUNCH OF NOTES INTO ESCROW<ESC>P2003<ESC>\\\\",
                json.dumps([
                    "BUNCH NOTE ACCEPTOR (STATE > BNA)",
                    "SELECT NOTE COUNTS TO INSERT INTO ESCROW",
                    "ACCEPTED DENOMINATIONS: BDT 1000, 500, 100"
                ]),
                json.dumps({
                    "A": "CONFIRM DEPOSIT",
                    "B": "ADD MORE NOTES",
                    "C": "REFUND ESCROW",
                    "D": "CANCEL",
                    "F": "", "G": "", "H": "", "I": ""
                }),
                "G03_DEPOSIT", 0, now
            ),
            (
                "009", "Fund Transfer Beneficiary Account Entry (State 011 - State H)",
                "<FF><SI>CDENTER BENEFICIARY ACCOUNT NUMBER (BUFFER B)",
                json.dumps([
                    "INFORMATION ENTRY (STATE H - BUFFER B)",
                    "KEY IN DESTINATION ACCOUNT NUMBER",
                    "ON THE KEYPAD AND PRESS ENTER"
                ]),
                json.dumps({
                    "A": "CONFIRM ACCOUNT",
                    "B": "", "C": "",
                    "D": "CANCEL",
                    "F": "", "G": "", "H": "", "I": ""
                }),
                "G01_PRESS_KEY", 0, now
            ),
            (
                "010", "Please Wait - Contacting Central Host (State 008 - State I)",
                "<FF><SI>FDPLEASE WAIT WHILE YOUR TRANSACTION IS PROCESSED...",
                json.dumps([
                    "COMMUNICATING WITH BAOBAB CENTRAL HOST",
                    "SENDING NDC SOLICITED REQUEST (11)...",
                    "VERIFYING PIN BLOCK VIA THALES 10K HSM..."
                ]),
                json.dumps({"A": "", "B": "", "C": "", "D": "", "F": "", "G": "", "H": "", "I": ""}),
                "WAIT_HOST", 0, now
            ),
            (
                "050", "Transaction Approved - Take Cash & Receipt (Close State 009 - State J)",
                "<FF><SI>DDTRANSACTION APPROVED<SI>FDPLEASE TAKE YOUR CARD, CASH AND RECEIPT<ESC>P2005<ESC>\\\\",
                json.dumps([
                    "TRANSACTION APPROVED BY CENTRAL HOST",
                    "PLEASE COLLECT YOUR CASH FROM SHUTTER",
                    "AND TAKE YOUR CARD AND PRINTED RECEIPT"
                ]),
                json.dumps({
                    "A": "ANOTHER TRANSACTION",
                    "B": "", "C": "",
                    "D": "EJECT CARD & FINISH",
                    "F": "", "G": "", "H": "", "I": ""
                }),
                "G05_TAKE_CASH", 0, now
            ),
            (
                "055", "Card Captured / Retained Screen (State J Table Entry 5 / C04)",
                "<FF><SI>DDYOUR CARD HAS BEEN RETAINED BY BANK SECURITY",
                json.dumps([
                    "ALERT: CARD RETAINED IN CAPTURE BIN",
                    "EXCESSIVE PIN TRIES OR HOST CAPTURE FLAG=1",
                    "PLEASE CONTACT ISSUING BANK SUPPORT"
                ]),
                json.dumps({"A": "RETURN TO IDLE", "B": "", "C": "", "D": "", "F": "", "G": "", "H": "", "I": ""}),
                "CARD_CAPTURED", 1, now
            ),
            (
                "C00", "More Time Prompt (Reserved Screen C00 - Time-Out State)",
                "<FF><SI>DDDO YOU REQUIRE MORE TIME?",
                json.dumps([
                    "SESSION TIMEOUT WARNING (SCREEN C00)",
                    "DO YOU WISH TO CONTINUE THIS TRANSACTION?"
                ]),
                json.dumps({"A": "YES - MORE TIME", "B": "NO - EJECT CARD", "C": "", "D": "", "F": "", "G": "", "H": "", "I": ""}),
                "TIMEOUT", 1, now
            ),
            (
                "C02", "Out of Service (Reserved Screen C02)",
                "<FF><SI>FDTERMINAL TEMPORARILY OUT OF SERVICE",
                json.dumps([
                    "RESERVED SCREEN C02: OUT OF SERVICE",
                    "THIS TERMINAL IS CURRENTLY CLOSED",
                    "BY CENTRAL HOST OR SUPERVISOR"
                ]),
                json.dumps({"A": "", "B": "", "C": "", "D": "", "F": "", "G": "", "H": "", "I": ""}),
                "OUT_OF_SERVICE", 1, now
            ),
            (
                "C03", "Supervisor Mode Active (Reserved Screen C03 / M00)",
                "<FF><SI>CDSUPERVISOR / VDM REPLENISHMENT MODE ACTIVE",
                json.dumps([
                    "RESERVED SCREEN C03: IN SUPERVISOR MODE",
                    "OPERATOR REPLENISHMENT, CASSETTE COUNTERS,",
                    "AND KEY CEREMONY MENU ACTIVE"
                ]),
                json.dumps({"A": "", "B": "", "C": "", "D": "", "F": "", "G": "", "H": "", "I": ""}),
                "SUPERVISOR", 1, now
            )
        ]
        cur.executemany("INSERT INTO ndc_screens VALUES (?, ?, ?, ?, ?, ?, ?, ?)", screens)

    # 3. Seed Chapter 2 State Tables (States 000 to 012)
    cur.execute("SELECT COUNT(*) as cnt FROM ndc_states")
    if cur.fetchone()["cnt"] == 0:
        states = [
            (
                "000", "A", "Card Read State (Table 2-3)",
                json.dumps({
                    "screen_number": "001",
                    "good_read_next_state": "001",
                    "error_screen_number": "001",
                    "read_condition_1": "002",  # Track 2
                    "read_condition_2": "006",  # Track 1 & 2
                    "read_condition_3": "008",  # EMV Chip Connect
                    "card_return_flag": "001",  # Return on Tx Reply
                    "no_fit_match_next_state": "009"
                }), now
            ),
            (
                "001", "B", "PIN Entry State (Table 2-5)",
                json.dumps({
                    "screen_number": "002",
                    "timeout_next_state": "009",
                    "cancel_next_state": "009",
                    "local_pin_good_next_state": "002",
                    "max_bad_pins_next_state": "009",
                    "error_screen_number": "002",
                    "remote_pin_next_state": "002",
                    "max_pin_retries": "003"
                }), now
            ),
            (
                "002", "D", "Pre-Set Operation Code Buffer State (Table 2-7)",
                json.dumps({
                    "next_state": "003",
                    "clear_mask": "000",  # Clear all 8 bytes to spaces
                    "a_preset_mask": "000",
                    "b_preset_mask": "000",
                    "c_preset_mask": "000",
                    "d_preset_mask": "000"
                }), now
            ),
            (
                "003", "Y", "Eight FDK Selection Function State - Main Menu (Table 2-38)",
                json.dumps({
                    "screen_number": "003",
                    "timeout_next_state": "009",
                    "cancel_next_state": "009",
                    "fdk_map": {
                        "A": {"next_state": "005", "op_code": "A A     ", "tx_name": "CASH_WITHDRAWAL"},
                        "B": {"next_state": "004", "op_code": "B A     ", "tx_name": "FAST_CASH"},
                        "C": {"next_state": "008", "op_code": "C A     ", "tx_name": "BALANCE_INQUIRY"},
                        "D": {"next_state": "008", "op_code": "D A     ", "tx_name": "MINI_STATEMENT"},
                        "F": {"next_state": "007", "op_code": "F A     ", "tx_name": "PIN_CHANGE"},
                        "G": {"next_state": "010", "op_code": "G A     ", "tx_name": "CASH_DEPOSIT"},
                        "H": {"next_state": "011", "op_code": "H A     ", "tx_name": "FUND_TRANSFER"},
                        "I": {"next_state": "009", "op_code": "I       ", "tx_name": "EXIT"}
                    },
                    "active_fdk_mask": "255"
                }), now
            ),
            (
                "004", "X", "FDK Information Entry State - Fast Cash Amounts (Table 2-36)",
                json.dumps({
                    "screen_number": "004",
                    "timeout_next_state": "009",
                    "cancel_next_state": "003",
                    "fdk_next_state": "006",
                    "buffer_id": "030",  # Amount buffer
                    "fdk_amounts": {
                        "A": 500,
                        "B": 1000,
                        "C": 2000,
                        "D": 5000,
                        "F": 3000,
                        "G": 10000,
                        "H": 20000,
                        "I": 0  # Switch to custom amount entry State 005
                    }
                }), now
            ),
            (
                "005", "F", "Amount Entry State (Table 2-10)",
                json.dumps({
                    "screen_number": "005",
                    "timeout_next_state": "009",
                    "cancel_next_state": "003",
                    "fdk_a_next_state": "006",  # Confirm -> Go to State G (Amount Check)
                    "fdk_b_next_state": "005",  # Clear
                    "fdk_c_next_state": "255",
                    "fdk_d_next_state": "003",  # Back to Menu
                    "amount_display_screen": "005"
                }), now
            ),
            (
                "006", "G", "Amount Check State - Cassette Denominations & 50-Note Limit (Table 2-11)",
                json.dumps({
                    "true_next_state": "008",   # Dispensable -> Send NDC 11 Request (State I)
                    "false_next_state": "012",  # Non-dispensable -> Error Screen 006
                    "buffer_to_check": "000",   # Amount buffer
                    "integer_multiple": "100",
                    "decimal_places": "000",
                    "currency_type": "001",
                    "check_condition": "003"    # Full DCCMT cassette check
                }), now
            ),
            (
                "007", "b", "Customer-Selectable PIN State - PIN Change (Table 2-41)",
                json.dumps({
                    "first_entry_screen": "007",
                    "timeout_next_state": "009",
                    "cancel_next_state": "003",
                    "good_next_state": "008",
                    "csp_fail_next_state": "003",
                    "second_entry_screen": "007",
                    "mismatch_screen": "007"
                }), now
            ),
            (
                "008", "I", "Transaction Request State - Send NDC 11 to Host (Table 2-15)",
                json.dumps({
                    "screen_number": "010",
                    "timeout_next_state": "009",
                    "send_track2": "001",
                    "send_track1_3": "001",
                    "send_opcode": "001",
                    "send_amount": "001",
                    "send_pin_buffer_a": "001",
                    "send_buffers_b_c": "003"
                }), now
            ),
            (
                "009", "J", "Close State - Eject/Capture Card & Present Receipt (Table 2-21)",
                json.dumps({
                    "receipt_delivered_screen": "050",
                    "next_state": "000",
                    "no_receipt_screen": "050",
                    "card_retained_screen": "055",
                    "statement_delivered_screen": "050",
                    "bna_notes_returned_screen": "050"
                }), now
            ),
            (
                "010", ">", "Cash Accept State - BNA / CRM Cash Deposit (Table 2-49)",
                json.dumps({
                    "screen_number": "008",
                    "good_next_state": "008",
                    "cancel_next_state": "003",
                    "device_error_next_state": "009",
                    "timeout_next_state": "009",
                    "accepted_denominations": [1000, 500, 100]
                }), now
            ),
            (
                "011", "H", "Information Entry State - Beneficiary Account Entry (Table 2-14)",
                json.dumps({
                    "screen_number": "009",
                    "timeout_next_state": "009",
                    "cancel_next_state": "003",
                    "fdk_a_next_state": "005",  # After Account -> Enter Transfer Amount (State 005)
                    "buffer_param": "003"       # Display as keyed in, store in Buffer B
                }), now
            ),
            (
                "012", "E", "Four FDK Selection - Amount Check Failed Recovery (Table 2-9)",
                json.dumps({
                    "screen_number": "006",
                    "timeout_next_state": "009",
                    "cancel_next_state": "009",
                    "fdk_a_next_state": "005",  # Re-enter custom amount
                    "fdk_b_next_state": "004",  # Go to Fast Cash
                    "fdk_c_next_state": "255",
                    "fdk_d_next_state": "003"   # Main Menu
                }), now
            )
        ]
        cur.executemany("INSERT INTO ndc_states VALUES (?, ?, ?, ?, ?)", states)

    conn.commit()
    conn.close()


def get_all_states() -> List[Dict[str, Any]]:
    conn = get_connection()
    cur = conn.cursor()
    cur.execute("SELECT * FROM ndc_states ORDER BY state_number ASC")
    rows = []
    for r in cur.fetchall():
        d = dict(r)
        try:
            d["entries"] = json.loads(d.pop("entries_json", "{}"))
        except Exception:
            d["entries"] = {}
        rows.append(d)
    conn.close()
    return rows


def get_all_screens() -> Dict[str, Dict[str, Any]]:
    conn = get_connection()
    cur = conn.cursor()
    cur.execute("SELECT * FROM ndc_screens ORDER BY screen_number ASC")
    screens = {}
    for r in cur.fetchall():
        d = dict(r)
        try:
            d["lines"] = json.loads(d.pop("lines_json", "[]"))
            d["fdk_labels"] = json.loads(d.pop("fdk_labels_json", "{}"))
        except Exception:
            d["lines"] = []
            d["fdk_labels"] = {}
        screens[d["screen_number"]] = d
    conn.close()
    return screens


def get_all_fits() -> List[Dict[str, Any]]:
    conn = get_connection()
    cur = conn.cursor()
    cur.execute("SELECT * FROM ndc_fits ORDER BY fit_id ASC")
    rows = [dict(r) for r in cur.fetchall()]
    conn.close()
    return rows

