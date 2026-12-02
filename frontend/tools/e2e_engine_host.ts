// Drives the REAL ATM engine (wallet, chip insert, PIN, withdrawal) against a running host.
(globalThis as any).localStorage = { _m: {} as Record<string, string>, getItem(k: string) { return this._m[k] ?? null; }, setItem(k: string, v: string) { this._m[k] = v; }, removeItem(k: string) { delete this._m[k]; } };
(globalThis as any).window = globalThis;
const BASE = 'http://127.0.0.1:8000';
const PAN = '4567890123450001';
let fails = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${x ? '  -> ' + x : ''}`); if (!c) fails++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { engine } = await import('../src/atm/engine');
  const e: any = engine;
  const waitPhase = async (p: string, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (e.state.phase === p) return true; await sleep(100); } return false; };
  const typePin = (pin: string) => { for (const d of pin) e.key(d); e.key('ENTER'); };

  engine.setHost('HTTP', BASE, 'BASIA001');
  const sync = await engine.syncFromHost('BASIA001', BASE);
  check('ATM profile synced from host (keys, cassettes)', sync.ok, sync.message);

  const lk = await engine.lookupCard(PAN);
  check('wallet search by PAN finds the card and brings its chip', lk.ok && !!lk.card?.chip, lk.message);
  engine.addToWallet(lk.card!);
  check('wallet holds only the added card and never a PIN', e.state.wallet.length === 1 && !('pin' in e.state.wallet[0]) && e.state.wallet[0].chip.offline_pin === null);

  console.log('--- A) chip card: insert, read, PIN, withdrawal');
  engine.insertCard(PAN);
  check('card slot INSERTING with chip reader READING', e.state.chip.reader === 'READING');
  check('PIN screen reached after the chip was read', await waitPhase('PIN', 6000));
  check('chip read OK, entry mode 05, track 2 taken from the chip', e.state.chip.reader === 'OK' && e.state.chip.entryMode === '05' && e.state.card.track2.includes('=') , `T2 ${e.state.card.track2}`);
  check('APDU log recorded (SELECT, GPO, READ RECORD ...)', e.state.chip.apdu.length >= 10, `${e.state.chip.apdu.length} lines`);
  typePin('1234');
  check('PIN accepted by host (menu)', await waitPhase('MENU', 8000), `phase ${e.state.phase}`);
  await sleep(1100);
  await e.transact('WD', { amount: 500 });
  check('withdrawal approved by the host (card ejected first, cash pending)', e.state.phase === 'TAKE_CARD' && !!e.ctx.pending, `phase ${e.state.phase}`);
  check('chip authenticated the host (ARPC valid) and approved (TC)', e.state.chip.arpcValid === true && e.state.chip.secondAc === 'TC', `ARPC ${e.state.chip.arpc}`);
  check('chip ATC increased and was stored in the wallet', e.state.wallet[0].chip.state.atc === 1, `wallet ATC ${e.state.wallet[0].chip.state.atc}`);
  check('HSM-style trace: first GAC and second GAC visible in the kernel steps', e.state.chip.steps.some((s: any) => s.title === 'First GENERATE AC') && e.state.chip.steps.some((s: any) => s.title === 'Second GENERATE AC'));
  const journal = e.state.journal.map((j: any) => j.text).join('\n');
  check('journal shows the EMV events', /FIRST GENERATE AC/.test(journal) && /SECOND GENERATE AC -> TC/.test(journal));

  const settle = async () => { const t0 = Date.now(); while (Date.now() - t0 < 45000) { const p = e.state.phase; if (p === 'IDLE') return true; if (p === 'TAKE_CARD') e.takeCard(); else if (p === 'TAKE_CASH' && e.state.dispenser.status === 'PRESENTED') e.takeCash(); else if (e.state.receipt.status === 'PRESENTED') e.takeReceipt(); await sleep(300); } return false; };
  const lastDispense = (amt?: number) => e.state.cashLog.filter((r: any) => r.event === 'DISPENSE' && (amt === undefined || r.amount === amt))[0];
  const dispensed = () => { const r = lastDispense(); return r ? `BDT ${r.amount} notes/cassette ${JSON.stringify(r.notes)} ${r.status}` : 'none'; };
  check('cash dispensed and the ATM returned to idle', await settle(), `dispensed ${dispensed()}`);

  console.log('--- B) cassette 1 (BDT 1000) EMPTY while other cassettes hold notes -> host plans from the real cassette status');
  engine.replenish(1, 1000, 0, 50);
  engine.insertCard(PAN);
  await waitPhase('PIN', 6000); typePin('1234'); await waitPhase('MENU', 8000); await sleep(1100);
  await e.transact('WD', { amount: 1500 });
  check('host approved 1500 with cassette 1 empty', e.state.phase === 'TAKE_CARD' && !!e.ctx.pending, `phase ${e.state.phase}`);
  const planned = e.ctx.pending ? e.ctx.pending.notes : [];
  check('notes come from cassettes 2-4 only (cassette 1 untouched)', planned.length === 4 && planned[0] === 0 && planned.reduce((a: number, b: number) => a + b, 0) > 0, `notes per cassette ${JSON.stringify(planned)}`);
  check('chip ATC advanced to 2', e.state.wallet[0].chip.state.atc === 2);
  await settle();
  const dr = lastDispense(1500);
  check('ATM dispensed BDT 1500 from cassettes 2-4 only (no 1000-note)', !!dr && dr.amount === 1500 && dr.notes[0] === 0 && dr.status !== 'FAILED', dispensed());

  console.log('--- C) damaged chip -> magstripe fallback (entry mode 80)');
  engine.setChipFail(true);
  engine.insertCard(PAN);
  await waitPhase('PIN', 6000);
  check('reader reports FALLBACK, no chip session', e.state.chip.reader === 'FALLBACK' && !e.ctx.emvActive, e.state.chip.error);
  typePin('1234'); await waitPhase('MENU', 8000); await sleep(1100);
  await e.transact('BAL', {});
  check('balance inquiry processed through the magstripe fallback path', e.state.phase === 'INFO' || e.state.phase === 'RESULT', `phase ${e.state.phase}`);
  check('chip counters untouched by the fallback', e.state.wallet[0].chip.state.atc === 2);

  console.log('\n' + (fails ? `${fails} CHECK(S) FAILED` : 'ALL ENGINE-LEVEL CHECKS PASSED'));
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error('ERROR', e); process.exit(2); });
