// End-to-end: ATM chip + kernel (TypeScript) <-> real Baobab host (Python) over the NDC interface.
import { EmvKernel } from '../src/atm/emvCcdKernel';
import type { ChipProfile } from '../src/atm/chip';
import { buildRequest11, macOk, parseReply4 } from '../src/atm/ndc';
import { encryptPin } from '../src/atm/crypto';
import { HttpHost } from '../src/atm/host';

const BASE = 'http://127.0.0.1:8000';
const PAN = process.env.PAN ?? '4567890123450001';
const CST = 'CST=1:1000:2000:1,2:500:2000:1,3:500:1500:1,4:100:2500:1;REJ=0';
let fails = 0;
let coord = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));   // the host builds STAN/RRN from the clock: one transaction per second
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`); if (!cond) fails++; };

async function main() {
  const sync = await (await fetch(`${BASE}/api/atm-terminals/by-atm-id/BASIA001/sync`)).json();
  const keys = sync.terminal.keys;
  const tak: string = keys.TAK.clear_hex, tpk: string = keys.TPK.clear_hex;
  const host = new HttpHost(BASE);
  const login = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'AdminPassword123!' }) })).json();
  const auth = { Authorization: `Bearer ${login.access_token}` };

  async function atmTransaction(opts: { amount: number; pin?: string; tamper?: boolean; reuse?: { icc: string }; fallback?: boolean }) {
    const lk = await (await fetch(`${BASE}/api/atm-terminals/card-lookup/${PAN}`)).json();
    const profile = lk.chip as ChipProfile;
    const kernel = new EmvKernel(profile);
    let track2: string, iccField: string;
    if (opts.fallback) {
      track2 = `;${PAN}=${lk.expiry}201${lk.track2_dd}?`;
      iccField = 'ICC=;EM=80';
    } else {
      const rd = kernel.readCard();
      if (!rd) throw new Error('chip read failed: ' + kernel.snap.error);
      track2 = rd.track2;
      const g = kernel.firstGenerateAc(opts.amount * 100, '01');
      if (!g) throw new Error('first GAC failed');
      iccField = g.iccField;
      if (opts.tamper) iccField = iccField.replace(/9F2608[0-9A-F]{16}/, '9F26080000000000000000');
    }
    await sleep(1100);
    const req = buildRequest11({ luno: sync.terminal.luno, coord: String.fromCharCode(65 + (coord++ % 26)), track2, opcode: 'AA', amountMinor: opts.amount * 100, pinBuf: encryptPin(opts.pin ?? '1234', PAN, tpk), bufB: '', bufC: CST, tak, icc: opts.reuse?.icc ?? iccField });
    const raw = await host.send(req, { atmId: 'BASIA001', luno: sync.terminal.luno });
    if (!raw) throw new Error('no host reply');
    if (!macOk(raw, tak)) throw new Error('reply MAC bad');
    const r = parseReply4(raw)!;
    return { kernel, r, iccField, rc: r.update.RC, icc: r.update.ICC };
  }

  console.log('--- A) approved chip withdrawal, full EMV round trip');
  const a = await atmTransaction({ amount: 500 });
  check('host approved (RC 00)', a.rc === '00', `RC=${a.rc} ${a.r.update.MSG}`);
  check('host returned issuer authentication data (tag 91) + ARC (tag 8A)', !!a.icc && a.icc.includes('91') && a.icc.includes('8A'), a.icc);
  const s2 = a.kernel.secondGenerateAc(a.rc === '00', a.icc);
  check('chip verified the ARPC (issuer authentication PASSED)', s2.issuerAuth === 'PASSED', JSON.stringify({ arpc: a.kernel.snap.arpc, valid: a.kernel.snap.arpcValid }));
  check('chip returned TC (second GENERATE AC approves)', s2.result === 'TC');
  check('chip ATC advanced to 1, decoded CSU approves', a.kernel.chip.state.atc === 1 && a.kernel.snap.csu?.issuerApproves === true);
  console.log(`      APDUs exchanged: ${a.kernel.snap.apdu.length / 1} lines; kernel steps: ${a.kernel.snap.steps.map((x) => x.title).join(' | ')}`);

  console.log('--- B) tampered cryptogram');
  const b = await atmTransaction({ amount: 200, tamper: true });
  check('host declines tampered ARQC (RC 85) and sends no issuer authentication', b.rc === '85' && !b.icc, `RC=${b.rc} ${b.r.update.MSG}`);
  const s2b = b.kernel.secondGenerateAc(false, b.icc);
  check('chip answers AAC when there is no issuer authentication', s2b.result === 'AAC' && s2b.issuerAuth === 'NO RESPONSE');

  console.log('--- C) replay of an old ICC message (same ATC)');
  const c = await atmTransaction({ amount: 500, reuse: { icc: a.iccField } });
  check('host declines the replay (RC 94)', c.rc === '94', `RC=${c.rc} ${c.r.update.MSG}`);
  const trs = await (await fetch(`${BASE}/api/emv-ccd/traces?limit=10`, { headers: auth })).json();
  check('...and the EMV trace says why: ATC already used', trs.traces.some((t: any) => t.response_code === '94' && t.result === 'REJECTED'), trs.traces.map((t: any) => `${t.result}/RC${t.response_code}`).join(','));

  console.log('--- D) a second genuine transaction continues the ATC sequence');
  const lk = await (await fetch(`${BASE}/api/atm-terminals/card-lookup/${PAN}`)).json();
  check('host now reports the chip ATC register = 1 (the card starts from the issuer value)', lk.chip.state.atc === 1, `atc=${lk.chip.state.atc}`);
  const d = await atmTransaction({ amount: 300 });
  check('approved with ATC 2', d.rc === '00' && d.kernel.snap.tags['9F36'] === '0002', `RC=${d.rc} ATC=${d.kernel.snap.tags['9F36']}`);
  d.kernel.secondGenerateAc(true, d.icc);

  console.log('--- E) chip fallback to magstripe (entry mode 80)');
  const e = await atmTransaction({ amount: 100, fallback: true });
  check('fallback allowed by default: processed as a magstripe transaction', e.rc === '00' || e.rc === '80', `RC=${e.rc} ${e.r.update.MSG}`);

  console.log('--- F) host-side EMV trace');
  const tr = await (await fetch(`${BASE}/api/emv-ccd/traces?limit=10`, { headers: auth })).json();
  check('EMV traces stored', tr.traces.length >= 3, tr.traces.map((t: any) => `${t.result}/ATC${t.atc}/RC${t.response_code}`).join(', '));
  const first = tr.traces.find((t: any) => t.result === 'APPROVED');
  const det = await (await fetch(`${BASE}/api/emv-ccd/traces/${first.id}?reveal=true`, { headers: auth })).json();
  check('trace shows ARQC received = calculated and ARPC', det.arqc_received === det.arqc_calculated && !!det.arpc, `ARQC ${det.arqc_received} ARPC ${det.arpc}`);
  console.log('      host trace steps: ' + det.steps.map((x: any) => x.title).join(' | '));
  check('ATM chip ARPC equals the host ARPC', a.kernel.snap.arpc === det.arpc || tr.traces.some((t: any) => t.arpc === a.kernel.snap.arpc));
  console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nALL END-TO-END CHECKS PASSED');
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error('E2E ERROR', e); process.exit(2); });
