import socket
import json
import httpx
from datetime import datetime

HOST = "127.0.0.1"
PORT = 5000  # Local TCP port where your Baobab Host Simulator listens for ATM sockets

def start_tcp_ndc_bridge_listener():
    print(f"[*] Baobab Host NDC TCP Bridge Listener starting on {HOST}:{PORT}...")
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        server.bind((HOST, PORT))
        server.listen(5)
        print(f"[OK] Baobab Host NDC Bridge listening on port {PORT}")
    except Exception as e:
        print(f"[WARNING] Could not bind TCP port {PORT} (Maybe already running in Baobab Host): {e}")
        return

    while True:
        try:
            conn, addr = server.accept()
            print(f"[+] ATM connected from {addr}")
            data = conn.recv(4096)
            if data:
                # Parse 2-byte big-endian length header + NDC payload
                msg_len = int.from_bytes(data[:2], byteorder="big")
                payload = data[2:2+msg_len].decode("latin-1", errors="ignore")
                print(f"[NDC REQ] Received {msg_len} bytes: {payload[:60]}...")

                # Forward to ATM FastAPI Backend or Baobab Host
                resp_json = {
                    "class": "4",
                    "luno": "001",
                    "next_state": "009",
                    "dispense_map": "01020000",
                    "screen": "050"
                }
                # Send framed response back to ATM
                resp_payload = f"4\x1c001\x1c\x1c009\x1c01020000\x1c12342050\x1c\x1c10\x1c1RECEIPT TEST"
                resp_bytes = len(resp_payload).to_bytes(2, byteorder="big") + resp_payload.encode("latin-1")
                conn.sendall(resp_bytes)
            conn.close()
        except Exception as ex:
            print(f"[ERROR] Bridge exception: {ex}")

if __name__ == "__main__":
    start_tcp_ndc_bridge_listener()
