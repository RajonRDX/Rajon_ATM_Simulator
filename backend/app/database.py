import sqlite3
import json
from pathlib import Path
from datetime import datetime
from typing import Dict, Any, List, Optional

DB_PATH = Path(__file__).resolve().parent.parent / "atm_ndc_terminal.db"


def get_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    conn = get_connection()
    cur = conn.cursor()

    # 1. Terminal Configuration & Status Table
    cur.execute('''
        CREATE TABLE IF NOT EXISTS terminal_config (
            luno TEXT PRIMARY KEY,
            terminal_name TEXT,
            product_class TEXT,
            config_id TEXT,
            service_mode TEXT,
            host_ip TEXT,
            host_port INTEGER,
            host_http_url TEXT,
            hsm_http_url TEXT,
            connection_mode TEXT,
            amount_buffer_length INTEGER,
            currency_code TEXT,
            currency_symbol TEXT,
            auto_retract_seconds INTEGER,
            updated_at TEXT
        )
    ''')

    # 2. Cash Cassettes Table (Type 1-4 Dispense + Reject + Retract + BNA Escrow/Vault)
    cur.execute('''
        CREATE TABLE IF NOT EXISTS cassettes (
            cassette_id INTEGER PRIMARY KEY,
            cassette_type INTEGER,
            label TEXT,
            currency TEXT,
            denomination INTEGER,
            initial_count INTEGER,
            current_count INTEGER,
            dispensed_count INTEGER,
            rejected_count INTEGER,
            retracted_count INTEGER,
            deposited_count INTEGER,
            low_threshold INTEGER,
            status TEXT,
            updated_at TEXT
        )
    ''')

    # 3. Cassette Cash Log Table (Audit trail of every dispense, reject, retract, replenish)
    cur.execute('''
        CREATE TABLE IF NOT EXISTS cassette_cash_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp TEXT,
            event_type TEXT,
            card_masked TEXT,
            tx_sequence TEXT,
            amount INTEGER,
            c1_notes INTEGER,
            c2_notes INTEGER,
            c3_notes INTEGER,
            c4_notes INTEGER,
            status TEXT,
            details TEXT
        )
    ''')

    # 4. Cryptographic Keys Table (EPP Key Store: TMK, TPK/AWK, TAK/MAC)
    cur.execute('''
        CREATE TABLE IF NOT EXISTS crypto_keys (
            key_name TEXT PRIMARY KEY,
            key_type TEXT,
            clear_hex TEXT,
            encrypted_under_tmk TEXT,
            kcv TEXT,
            comp1_hex TEXT,
            comp2_hex TEXT,
            load_method TEXT,
            updated_at TEXT
        )
    ''')

    # 5. APTRA State Tables (Chapter 2)
    cur.execute('''
        CREATE TABLE IF NOT EXISTS ndc_states (
            state_number TEXT PRIMARY KEY,
            state_type TEXT,
            description TEXT,
            entries_json TEXT,
            updated_at TEXT
        )
    ''')

    # 6. APTRA Screen Table (Chapter 3)
    cur.execute('''
        CREATE TABLE IF NOT EXISTS ndc_screens (
            screen_number TEXT PRIMARY KEY,
            title TEXT,
            raw_control_data TEXT,
            lines_json TEXT,
            fdk_labels_json TEXT,
            image_ref TEXT,
            is_reserved INTEGER,
            updated_at TEXT
        )
    ''')

    # 7. Financial Institution Table - FIT (Chapter 8)
    cur.execute('''
        CREATE TABLE IF NOT EXISTS ndc_fits (
            fit_id TEXT PRIMARY KEY,
            institution_name TEXT,
            bin_prefix TEXT,
            pbfmt TEXT,
            pmxpn INTEGER,
            pckln INTEGER,
            pin_check_mode TEXT,
            next_state_index INTEGER,
            updated_at TEXT
        )
    ''')

    # 8. Electronic Journal (EJ) Log Table
    cur.execute('''
        CREATE TABLE IF NOT EXISTS electronic_journal (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp TEXT,
            tx_sequence TEXT,
            severity TEXT,
            category TEXT,
            journal_line TEXT
        )
    ''')

    # 9. NDC Raw Packet Trace Table
    cur.execute('''
        CREATE TABLE IF NOT EXISTS ndc_packet_trace (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp TEXT,
            direction TEXT,
            msg_class TEXT,
            msg_subclass TEXT,
            summary TEXT,
            raw_ascii TEXT,
            raw_hex TEXT,
            parsed_json TEXT
        )
    ''')

    # 10. Test Cards / Local Host Sandbox Accounts (for standalone + Host sync)
    cur.execute('''
        CREATE TABLE IF NOT EXISTS sandbox_cards (
            pan TEXT PRIMARY KEY,
            cardholder_name TEXT,
            expiry TEXT,
            service_code TEXT,
            pin_clear TEXT,
            pvv TEXT,
            track1 TEXT,
            track2 TEXT,
            account_number TEXT,
            balance_bdt INTEGER,
            status TEXT,
            bad_pin_tries INTEGER
        )
    ''')

    conn.commit()
    seed_defaults(conn)
    conn.close()


def seed_defaults(conn: sqlite3.Connection):
    cur = conn.cursor()
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    # Seed Terminal Config if empty
    cur.execute("SELECT COUNT(*) as cnt FROM terminal_config")
    if cur.fetchone()["cnt"] == 0:
        cur.execute('''
            INSERT INTO terminal_config VALUES (
                '001', 'NCR SelfServ 6622 / APTRA Advance NDC 03.02', '5889', 'CFG_APTRA_01',
                'IN_SERVICE', '127.0.0.1', 5000, 'http://127.0.0.1:8000',
                'http://127.0.0.1:8001', 'HYBRID', 12, '050', 'BDT', 15, ?
            )
        ''', (now,))

    # Seed 4 Dispense Cassettes + 1 BNA Deposit Cassette if empty
    cur.execute("SELECT COUNT(*) as cnt FROM cassettes")
    if cur.fetchone()["cnt"] == 0:
        default_cassettes = [
            (1, 1, "Cassette 1 (Top - High Denom)", "BDT", 1000, 2000, 2000, 0, 0, 0, 0, 100, "OK", now),
            (2, 2, "Cassette 2 (Mid-Upper)", "BDT", 500, 2000, 2000, 0, 0, 0, 0, 100, "OK", now),
            (3, 3, "Cassette 3 (Mid-Lower)", "BDT", 500, 1500, 1500, 0, 0, 0, 0, 100, "OK", now),
            (4, 4, "Cassette 4 (Bottom - Low Denom)", "BDT", 100, 2500, 2500, 0, 0, 0, 0, 150, "OK", now),
            (5, 5, "BNA / CRM Recycle Vault", "BDT", 1000, 0, 0, 0, 0, 0, 0, 50, "OK", now),
        ]
        cur.executemany('''
            INSERT INTO cassettes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ''', default_cassettes)

    # Seed Default EPP Cryptographic Keys (Matches Baobab Host & Thales 10K Soft HSM defaults)
    cur.execute("SELECT COUNT(*) as cnt FROM crypto_keys")
    if cur.fetchone()["cnt"] == 0:
        # Default TMK = 0123456789ABCDEFFEDCBA9876543210
        # Default TPK (AWK) = FEDCBA98765432100123456789ABCDEF
        default_keys = [
            (
                "TMK", "MASTER_KEY",
                "0123456789ABCDEFFEDCBA9876543210",
                "N/A (MASTER)",
                "265A7B",
                "0123456789ABCDEF0123456789ABCDEF",
                "0000000000000000EFEDCBA987654321",
                "SUPERVISOR_COMPONENTS", now
            ),
            (
                "TPK", "PIN_WORKING_KEY",
                "FEDCBA98765432100123456789ABCDEF",
                "9E88D4B7A3F2110C4A90C3E182B19077",
                "8F4E12",
                "", "",
                "NDC_EXTENDED_KEY_CHANGE", now
            ),
            (
                "TAK", "MAC_WORKING_KEY",
                "89ABCDEF012345670123456789ABCDEF",
                "4C77A12098BB3310E45690F122334455",
                "C1903A",
                "", "",
                "NDC_EXTENDED_KEY_CHANGE", now
            )
        ]
        cur.executemany('''
            INSERT INTO crypto_keys VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ''', default_keys)

    # Seed Default Test Cards (Ready to insert out-of-the-box)
    cur.execute("SELECT COUNT(*) as cnt FROM sandbox_cards")
    if cur.fetchone()["cnt"] == 0:
        cards = [
            (
                "4532010000001234", "RAJON/MEHEDI HASAN MR", "2912", "201",
                "1234", "4821",
                "%B4532010000001234^RAJON/MEHEDI HASAN MR^29122010000000000?",
                ";4532010000001234=2912201123400000?",
                "0010203040001", 185000, "ACTIVE", 0
            ),
            (
                "5412750000005678", "RAHMAN/TANVIR MR", "2811", "201",
                "5678", "9104",
                "%B5412750000005678^RAHMAN/TANVIR MR^28112010000000000?",
                ";5412750000005678=2811201567800000?",
                "0010203040002", 72500, "ACTIVE", 0
            ),
            (
                "4111110000009999", "TEST/CAPTURE CARD", "2706", "101",
                "9999", "1122",
                "%B4111110000009999^TEST/CAPTURE CARD^27061010000000000?",
                ";4111110000009999=2706101999900000?",
                "0010203040003", 12000, "ACTIVE", 0
            )
        ]
        cur.executemany('''
            INSERT INTO sandbox_cards VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ''', cards)

    conn.commit()
