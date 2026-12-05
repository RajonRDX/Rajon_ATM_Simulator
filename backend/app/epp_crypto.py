from Crypto.Cipher import DES, DES3
from typing import Dict, Any, Tuple, Optional
from datetime import datetime
from .database import get_connection


def xor_hex(hex_a: str, hex_b: str) -> str:
    bytes_a = bytes.fromhex(hex_a)
    bytes_b = bytes.fromhex(hex_b)
    xored = bytes(a ^ b for a, b in zip(bytes_a, bytes_b))
    return xored.hex().upper()


def _get_cipher(key_hex: str):
    key_hex = key_hex.strip().upper()
    key_bytes = bytes.fromhex(key_hex)
    if len(key_bytes) == 8:
        return DES.new(key_bytes, DES.MODE_ECB)
    elif len(key_bytes) == 16:
        if key_bytes[:8] == key_bytes[8:]:
            return DES.new(key_bytes[:8], DES.MODE_ECB)
        return DES3.new(key_bytes + key_bytes[:8], DES3.MODE_ECB)
    elif len(key_bytes) == 24:
        return DES3.new(key_bytes, DES3.MODE_ECB)
    raise ValueError(f"Invalid DES/3DES key length: {len(key_hex)} hex chars")


def compute_kcv(key_hex: str) -> str:
    cipher = _get_cipher(key_hex)
    enc = cipher.encrypt(b"\x00" * 8)
    return enc.hex().upper()[:6]


def encrypt_block_ecb(key_hex: str, block_hex: str) -> str:
    cipher = _get_cipher(key_hex)
    return cipher.encrypt(bytes.fromhex(block_hex)).hex().upper()


def decrypt_block_ecb(key_hex: str, block_hex: str) -> str:
    cipher = _get_cipher(key_hex)
    return cipher.decrypt(bytes.fromhex(block_hex)).hex().upper()


def build_iso0_pin_block(pin: str, pan: str) -> Tuple[str, str, str]:
    clean_pin = "".join(ch for ch in str(pin) if ch.isdigit())
    if not (4 <= len(clean_pin) <= 12):
        raise ValueError("PIN must be between 4 and 12 digits.")
    clean_pan = "".join(ch for ch in str(pan) if ch.isdigit())
    if len(clean_pan) < 13:
        clean_pan = clean_pan.zfill(16)
    pin_len_hex = f"{len(clean_pin):X}"
    pin_line = f"0{pin_len_hex}{clean_pin}".ljust(16, "F")
    pan_12 = clean_pan[-13:-1]
    pan_line = f"0000{pan_12}"
    clear_pb = xor_hex(pin_line, pan_line)
    return pin_line, pan_line, clear_pb


def extract_iso0_pin(clear_block_hex: str, pan: str) -> Optional[str]:
    try:
        clean_pan = "".join(ch for ch in str(pan) if ch.isdigit())
        pan_12 = clean_pan[-13:-1]
        pan_line = f"0000{pan_12}"
        pin_field = xor_hex(clear_block_hex.upper(), pan_line)
        if pin_field[0] != "0":
            return None
        pin_len = int(pin_field[1], 16)
        if not (4 <= pin_len <= 12):
            return None
        pin = pin_field[2:2 + pin_len]
        return pin if pin.isdigit() else None
    except Exception:
        return None


def decrypt_pin_from_ndc(encrypted_block_hex: str, pan: str, tpk_hex: Optional[str] = None) -> Optional[str]:
    if not encrypted_block_hex or len(encrypted_block_hex) != 16:
        return None
    if not tpk_hex:
        keys = get_all_keys()
        tpk_hex = keys.get("TPK", {}).get("clear_hex", "FEDCBA98765432100123456789ABCDEF")
    clear_pb = decrypt_block_ecb(tpk_hex, encrypted_block_hex)
    return extract_iso0_pin(clear_pb, pan)


def encrypt_pin_for_ndc(pin: str, pan: str, pbfmt: str = "01") -> Dict[str, str]:
    keys = get_all_keys()
    tpk_hex = keys.get("TPK", {}).get("clear_hex", "FEDCBA98765432100123456789ABCDEF")
    tmk_hex = keys.get("TMK", {}).get("clear_hex", "0123456789ABCDEFFEDCBA9876543210")
    pin_line, pan_line, clear_pb = build_iso0_pin_block(pin, pan)
    encrypted_pb = encrypt_block_ecb(tpk_hex, clear_pb)
    return {
        "pin_line": pin_line,
        "pan_line": pan_line,
        "clear_pin_block": clear_pb,
        "encrypted_pin_block": encrypted_pb,
        "tpk_kcv": compute_kcv(tpk_hex),
        "tmk_kcv": compute_kcv(tmk_hex),
        "pbfmt": pbfmt
    }


def generate_ansi_x919_mac(message_ascii: str, tak_hex: Optional[str] = None) -> str:
    if not tak_hex:
        keys = get_all_keys()
        tak_hex = keys.get("TAK", {}).get("clear_hex", "89ABCDEF012345670123456789ABCDEF")
    tak_bytes = bytes.fromhex(tak_hex)
    k_left = tak_bytes[:8]
    k_right = tak_bytes[8:16] if len(tak_bytes) >= 16 else tak_bytes[:8]

    data = message_ascii.encode("latin-1", errors="ignore")
    rem = len(data) % 8
    if rem != 0:
        data += b"\x00" * (8 - rem)
    if not data:
        data = b"\x00" * 8

    des_left = DES.new(k_left, DES.MODE_ECB)
    des_right = DES.new(k_right, DES.MODE_ECB)

    block = b"\x00" * 8
    for i in range(0, len(data), 8):
        chunk = data[i:i+8]
        xored = bytes(a ^ b for a, b in zip(block, chunk))
        block = des_left.encrypt(xored)

    step2 = des_right.decrypt(block)
    final_block = des_left.encrypt(step2)
    return final_block.hex().upper()[:8]


def verify_ansi_x919_mac(raw_msg_with_fs: str, tak_hex: Optional[str] = None) -> bool:
    idx = raw_msg_with_fs.rfind("\x1c")
    if idx < 0:
        return False
    body = raw_msg_with_fs[:idx]
    mac_received = raw_msg_with_fs[idx + 1:].strip().upper()
    expected = generate_ansi_x919_mac(body, tak_hex)
    return mac_received == expected


def get_all_keys() -> Dict[str, Dict[str, Any]]:
    conn = get_connection()
    cur = conn.cursor()
    cur.execute("SELECT * FROM crypto_keys")
    rows = [dict(r) for r in cur.fetchall()]
    conn.close()
    return {r["key_name"]: r for r in rows}


def load_tmk_components(comp1_hex: str, comp2_hex: str) -> Dict[str, Any]:
    c1 = comp1_hex.strip().replace(" ", "").upper()
    c2 = comp2_hex.strip().replace(" ", "").upper()
    if len(c1) not in (16, 32) or len(c1) != len(c2):
        raise ValueError("Components must both be 16 or 32 hex characters.")

    combined_tmk = xor_hex(c1, c2)
    kcv = compute_kcv(combined_tmk)
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    conn = get_connection()
    cur = conn.cursor()
    cur.execute('''
        UPDATE crypto_keys
        SET clear_hex = ?, kcv = ?, comp1_hex = ?, comp2_hex = ?,
            load_method = 'SUPERVISOR_COMPONENTS', updated_at = ?
        WHERE key_name = 'TMK'
    ''', (combined_tmk, kcv, c1, c2, now))
    conn.commit()
    conn.close()
    return {"key_name": "TMK", "tmk_clear_hex": combined_tmk, "tmk_kcv": kcv, "updated_at": now}


def load_working_key_from_host(key_name: str, key_value_hex: str, is_encrypted_under_tmk: bool = False) -> Dict[str, Any]:
    key_name = key_name.upper()
    clean_hex = key_value_hex.strip().replace(" ", "").upper()
    keys = get_all_keys()
    tmk_clear = keys["TMK"]["clear_hex"]

    if is_encrypted_under_tmk:
        clear_hex = decrypt_block_ecb(tmk_clear, clean_hex)
        enc_hex = clean_hex
    else:
        clear_hex = clean_hex
        enc_hex = encrypt_block_ecb(tmk_clear, clean_hex)

    kcv = compute_kcv(clear_hex)
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    conn = get_connection()
    cur = conn.cursor()
    cur.execute('''
        UPDATE crypto_keys
        SET clear_hex = ?, encrypted_under_tmk = ?, kcv = ?,
            load_method = ?, updated_at = ?
        WHERE key_name = ?
    ''', (
        clear_hex, enc_hex, kcv,
        "HOST_ENCRYPTED_UNDER_TMK" if is_encrypted_under_tmk else "DIRECT_CLEAR_LOAD",
        now, key_name
    ))
    conn.commit()
    conn.close()
    return {"key_name": key_name, "clear_hex": clear_hex, "encrypted_under_tmk": enc_hex, "kcv": kcv, "updated_at": now}
