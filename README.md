# Q-CASH ATM 3D - NDC terminal simulator (frontend)

A real-time 3D ATM (React + Three.js) with a working NDC-style terminal engine and an embedded host,
so it runs standalone and can later be pointed at your own host.

## Run
    cd frontend
    npm install
    npm run dev          (http://localhost:5174)
    npm run build        (deploy the dist folder to Netlify)

## What you can do
* Click a card in the wallet (bottom-left) - it slides into the 3D card reader.
* Enter the PIN on the 3D keypad (or your keyboard). Test PINs are shown on the wallet cards.
* Pick a transaction with the 8 FDK buttons beside the screen: fast cash, withdrawal, balance, change PIN, mini statement.
* Take the card, then the cash (click the notes), then the receipt (click the paper) - all in 3D.
* Supervisor panel (bottom-right): cassettes and denominations, cash log, electronic journal,
  key ceremony (TMK components), host key change, fault injection, NDC packet inspector, host link settings.

## Architecture
    src/atm/engine.ts   terminal state machine, cassettes, journal, cash log, keys, faults
    src/atm/ndc.ts      NDC-style message builders/parsers (11, 4, 22, 12, 1, key change)
    src/atm/host.ts     LocalHost (embedded authorisation host) and HttpHost (gateway adapter)
    src/atm/crypto.ts   ISO-0 PIN block, 3DES, KCV, X9.19-style MAC
    src/atm/screen.ts   LCD renderer (canvas) incl. lead-through pictograms
    src/scene/*         3D cabinet, keypad, FDKs, card reader, dispenser, printer, camera rig
    src/ui/Supervisor.tsx  supervisor panel

## Connecting your own host later
Set Host > mode HTTP and the gateway URL. The ATM POSTs  {"ndc": "11<FS>001<FS>..."}  to  <url>/ndc
and expects  {"ndc": "4<FS>001<FS>..."}  back (or null on timeout). Control characters are written as
<FS> <GS> <RS> tags. Browsers cannot open raw TCP, so your Python backend should accept this JSON,
add the 2-byte length header, send it to the host port and relay the reply.

## Important
Message field layouts are a working placeholder based on the first simulator. They must be checked
against the NCR APTRA Advance NDC reference manual before real host integration.
