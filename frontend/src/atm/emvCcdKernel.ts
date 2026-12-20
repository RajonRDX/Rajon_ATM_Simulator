// emvCcdKernel.ts - the ATM's EMV 4.4 CCD CV5 terminal kernel (contact chip, online-only ATM profile).
// Flow:  PSE -> AID select -> GPO -> READ RECORDs -> processing restrictions -> CVM -> terminal risk management
//        -> terminal action analysis -> GENERATE AC (ARQC) -> [online to the host] -> GENERATE AC (TC/AAC)
// Every APDU and every decision is recorded for the Chip Inspector.
import { ChipCard, type ChipProfile } from './chip';
import {
  buildDolData, bytesHex, decodeAip, decodeCid, decodeCsu, decodeIad, decodeTsi, decodeTvr, hexBytes, parseTlv, splitDolData, tlv, tlvList, tlvMap
} from './emvcore';

export interface ApduLine { n: number; dir: 'C' | 'R'; hex: string; label: string; sw?: string }
export interface KernelStep { n: number; title: string; ok: boolean; detail: string }

export interface TermConfig {
  country: string; // 9F1A
  currency: string; // 5F2A
  type: string; // 9F35  14 = financial institution, unattended, online only
  capabilities: string; // 9F33
  appVersion: string; // 9F09
  ifdSerial: string; // 9F1E (8 bytes hex)
  tacDenial: string;
  tacOnline: string;
  tacDefault: string;
}

export const ATM_TERMINAL: TermConfig = {
  country: '0050', currency: '0050', type: '14', capabilities: '604800', appVersion: '008C', ifdSerial: '41544D3030303031',
  tacDenial: '0000000000', tacOnline: 'FFFFFFFFFF', tacDefault: 'FFFFFFFFFF'
};

export interface ChipSessionSnapshot {
  reader: 'IDLE' | 'READING' | 'OK' | 'FALLBACK' | 'ERROR';
  entryMode: '05' | '07' | '80' | '02' | '';
  card: { label: string; aid: string; pan: string; psn: string; expiry: string; scheme: string; name: string } | null;
  apdu: ApduLine[];
  steps: KernelStep[];
  tags: Record<string, string>;
  aip: string[];
  atc: number;
  pinTries: number;
  tvr: string[];
  tvrHex: string;
  tsi: string[];
  tsiHex: string;
  cvm: string;
  cid: string;
  arqc: string;
  iad: ReturnType<typeof decodeIad> | null;
  arpcValid: boolean | null;
  arpc: string;
  csu: ReturnType<typeof decodeCsu> | null;
  secondAc: '' | 'TC' | 'AAC';
  lab: { sessionKey?: string; mk?: string; input?: string };
  error: string;
  issuerCustody?: string;
  mdkKeyId?: string;
  respDe55?: string;
  cvmResultsHex?: string;
  aipHex?: string;
  iadHex?: string;
  scriptResults9f5b?: string;
}

export const emptySession = (): ChipSessionSnapshot => ({
  reader: 'IDLE', entryMode: '', card: null, apdu: [], steps: [], tags: {}, aip: [], atc: 0, pinTries: 0, tvr: [], tvrHex: '', tsi: [], tsiHex: '', cvm: '', cid: '',
  arqc: '', iad: null, arpcValid: null, arpc: '', csu: null, secondAc: '', lab: {}, error: '',
  issuerCustody: '', mdkKeyId: '', respDe55: '', cvmResultsHex: '', aipHex: '', iadHex: '', scriptResults9f5b: ''
});

const hex = (n: number, w: number) => n.toString(16).padStart(w, '0').toUpperCase();
const yymmdd = (d = new Date()) => `${String(d.getFullYear() % 100).padStart(2, '0')}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

export class EmvKernel {
  chip: ChipCard;
  snap: ChipSessionSnapshot = emptySession();
  private n = 0;
  private sn = 0;
  private tvr = '0000000000';
  private tsi = '0000';
  private cvmResult = '000000';
  private amountMinor = 0;
  private txnType = '01';
  private cdolValues: Record<string, string> = {};

  constructor(profile: ChipProfile, public term: TermConfig = ATM_TERMINAL, private now: () => Date = () => new Date()) {
    this.chip = new ChipCard(profile);
    this.snap.pinTries = this.chip.state.pin_try_counter;
    this.snap.atc = this.chip.state.atc;
  }

  private apdu(c: string): { data: string; sw: string } {
    const r = this.chip.transmit(c);
    this.snap.apdu.push({ n: ++this.n, dir: 'C', hex: c, label: r.label });
    this.snap.apdu.push({ n: this.n, dir: 'R', hex: r.data + r.sw, label: r.sw === '9000' ? 'OK' : `SW ${r.sw}`, sw: r.sw });
    return r;
  }
  private step(title: string, ok: boolean, detail: string) {
    this.snap.steps.push({ n: ++this.sn, title, ok, detail });
  }
  private setBit(h: string, byte: number, mask: number): string {
    const b = hexBytes(h);
    b[byte] |= mask;
    return bytesHex(b);
  }

  /** application selection + initiation + read application data. Returns the Track 2 string, or null when the chip cannot be used. */
  readCard(): { track2: string; pan: string; expiry: string; name: string } | null {
    const s = this.snap;
    s.reader = 'READING';
    const atr = this.chip.reset();
    s.apdu.push({ n: ++this.n, dir: 'R', hex: atr.atr, label: 'ATR (answer to reset)' });
    // 1. PSE
    const pse = this.apdu('00A404000E315041592E5359532E4444463031' + '00');
    this.step('Select PSE 1PAY.SYS.DDF01', pse.sw === '9000', pse.sw === '9000' ? 'payment system directory present' : `no PSE (SW ${pse.sw}), trying the AID list`);
    let aid = '';
    if (pse.sw === '9000') {
      const rec = this.apdu('00B2010C00');
      if (rec.sw === '9000') {
        const t = tlvMap(parseTlv(rec.data)[0].value);
        const app = parseTlv(t['61'] ?? '');
        aid = app.find((x) => x.tag === '4F')?.value ?? '';
      }
    }
    if (!aid) aid = this.chip.profile.aid;
    // 2. SELECT AID
    const sel = this.apdu(`00A40400${hex(aid.length / 2, 2)}${aid}00`);
    if (sel.sw !== '9000') return this.fail(`Application select failed (SW ${sel.sw})`);
    const fci = tlvMap(tlvMap(sel.data)['6F'] ?? '');
    const prop = tlvMap(fci['A5'] ?? '');
    this.step('Select application', true, `AID ${aid} - PDOL ${prop['9F38'] ?? 'none'}`);
    // 3. GPO
    const pdolData = buildDolData(prop['9F38'] ?? '', { '9F35': this.term.type, '9F33': this.term.capabilities, '9F1A': this.term.country });
    const gpo = this.apdu(`80A80000${hex(2 + pdolData.length / 2, 2)}83${hex(pdolData.length / 2, 2)}${pdolData}00`);
    if (gpo.sw !== '9000') return this.fail(`GET PROCESSING OPTIONS failed (SW ${gpo.sw})`);
    const g = tlvMap(tlvMap(gpo.data)['77'] ?? '');
    s.tags['82'] = g['82'];
    s.aip = decodeAip(g['82']);
    this.step('Get processing options', true, `AIP ${g['82']}: ${s.aip.join('; ') || '-'}`);
    // 4. READ RECORD per AFL
    const afl = g['94'] ?? '';
    for (let i = 0; i + 8 <= afl.length; i += 8) {
      const sfi = parseInt(afl.slice(i, i + 2), 16) >> 3;
      const first = parseInt(afl.slice(i + 2, i + 4), 16);
      const last = parseInt(afl.slice(i + 4, i + 6), 16);
      for (let r = first; r <= last; r++) {
        const rr = this.apdu(`00B2${hex(r, 2)}${hex((sfi << 3) | 4, 2)}00`);
        if (rr.sw !== '9000') return this.fail(`READ RECORD SFI ${sfi} record ${r} failed (SW ${rr.sw})`);
        Object.assign(s.tags, tlvMap(tlvMap(rr.data)['70'] ?? ''));
      }
    }
    s.tags['84'] = aid;
    const t = s.tags;
    this.step('Read application data', !!(t['5A'] && t['57']), `PAN ${t['5A']?.replace(/F$/, '')}, expiry ${t['5F24']}, PSN ${t['5F34']}, Track 2 equivalent present`);
    if (!t['5A'] || !t['57']) return this.fail('Mandatory card data missing (PAN / Track 2 equivalent)');

    // ODA: not supported by this ATM profile
    this.tvr = this.setBit(this.tvr, 0, 0x80);
    this.step('Offline data authentication', true, 'not performed - online-only ATM (TVR byte1 bit8)');
    // processing restrictions
    const today = yymmdd(this.now());
    if (t['9F08'] && t['9F08'] !== this.term.appVersion) { this.tvr = this.setBit(this.tvr, 1, 0x80); }
    if (t['5F24'] && t['5F24'] < today) { this.tvr = this.setBit(this.tvr, 1, 0x40); }
    if (t['5F25'] && t['5F25'] > today) { this.tvr = this.setBit(this.tvr, 1, 0x20); }
    const auc = t['9F07'] ?? 'FF00';
    const atmAllowed = !!(parseInt(auc.slice(0, 2), 16) & 0x02);
    if (!atmAllowed) { this.tvr = this.setBit(this.tvr, 1, 0x10); }
    this.step('Processing restrictions', atmAllowed, `app version ${t['9F08']} vs terminal ${this.term.appVersion}; expiry ${t['5F24']} vs today ${today}; AUC ${auc} (valid at ATMs: ${atmAllowed})`);

    s.card = { label: this.chip.profile.label, aid, pan: t['5A'].replace(/F$/, ''), psn: t['5F34'], expiry: t['5F24'].slice(0, 4), scheme: this.chip.profile.scheme, name: this.chip.profile.cardholder_name };
    s.reader = 'OK';
    s.entryMode = '05';
    const t2 = t['57'].toUpperCase().replace(/F$/, '').replace('D', '=');
    this.publish();
    return { track2: `;${t2}?`, pan: s.card.pan, expiry: s.card.expiry, name: s.card.name };
  }

  private fail(msg: string) {
    this.snap.reader = 'ERROR';
    this.snap.error = msg;
    this.step('Chip read', false, msg);
    this.publish();
    return null;
  }
  private publish() {
    this.snap.atc = this.chip.state.atc;
    this.snap.pinTries = this.chip.state.pin_try_counter;
    this.snap.tvrHex = this.tvr;
    this.snap.tvr = decodeTvr(this.tvr);
    this.snap.tsiHex = this.tsi;
    this.snap.tsi = decodeTsi(this.tsi);
    this.snap.lab = { sessionKey: this.chip.lab.sessionKey, mk: this.chip.lab.mk, input: this.chip.lab.input };
  }

  /** cardholder verification + terminal risk management + action analysis + first GENERATE AC. Returns the ICC field for the host. */
  firstGenerateAc(amountMinor: number, txnType: string, un?: string): { iccField: string; tags: Record<string, string> } | null {
    const s = this.snap;
    const t = s.tags;
    this.amountMinor = amountMinor;
    this.txnType = txnType;
    // CVM: online enciphered PIN (the ATM already sent the PIN block to the host in the PV request)
    const cvm = (t['8E'] ?? '').length >= 20 ? hexBytes(t['8E']).slice(8) : [];
    let chosen = 'No CVM';
    for (let i = 0; i + 1 < cvm.length; i += 2) {
      const code = cvm[i] & 0x3f;
      if (code === 0x02) { chosen = 'Enciphered PIN verified online'; this.cvmResult = bytesHex([cvm[i], cvm[i + 1], 0x00]); this.tvr = this.setBit(this.tvr, 2, 0x04); break; }
      if (code === 0x1f) { chosen = 'No CVM required'; this.cvmResult = bytesHex([cvm[i], cvm[i + 1], 0x02]); break; }
    }
    this.tsi = this.setBit(this.tsi.padEnd(4, '0'), 0, 0x40);
    s.cvm = chosen;
    this.step('Cardholder verification', true, `${chosen}; CVM results ${this.cvmResult}`);
    // terminal risk management: floor limit 0 and forced online (ATM)
    this.tvr = this.setBit(this.tvr, 3, 0x80 | 0x08);
    this.tsi = this.setBit(this.tsi, 0, 0x08);
    this.step('Terminal risk management', true, 'floor limit 0 exceeded, merchant forced online (TVR byte4)');
    // action analysis
    const denial = hexBytes(t['9F0E'] ?? '0000000000').map((b, i) => b | hexBytes(this.term.tacDenial)[i]);
    const denied = hexBytes(this.tvr).some((b, i) => b & denial[i]);
    const reqType = denied ? 0x00 : 0x80;
    this.step('Terminal action analysis', true, denied ? 'TVR matches IAC/TAC denial -> request AAC (decline)' : 'ATM is online-only (TAC online all set) -> request ARQC');

    const date = yymmdd(this.now());
    this.cdolValues = {
      '9F02': String(amountMinor).padStart(12, '0'), '9F03': '000000000000', '9F1A': this.term.country, '95': this.tvr, '5F2A': this.term.currency, '9A': date,
      '9C': txnType, '9F37': un ?? Array.from({ length: 4 }, () => hex(Math.floor(Math.random() * 256), 2)).join('')
    };
    const cdol1 = this.chip.profile.cdol1;
    const data = buildDolData(cdol1, this.cdolValues);
    const r = this.apdu(`80AE${hex(reqType, 2)}00${hex(data.length / 2, 2)}${data}00`);
    if (r.sw !== '9000') { this.fail(`GENERATE AC failed (SW ${r.sw})`); return null; }
    const g = tlvMap(tlvMap(r.data)['77'] ?? '');
    s.cid = g['9F27'];
    s.arqc = g['9F26'];
    s.iad = decodeIad(g['9F10']);
    this.step('First GENERATE AC', true, `CID ${g['9F27']} = ${decodeCid(g['9F27'])}; ATC ${parseInt(g['9F36'], 16)}; cryptogram ${g['9F26']}`);
    s.tags = { ...s.tags, '9F27': g['9F27'], '9F36': g['9F36'], '9F26': g['9F26'], '9F10': g['9F10'] };
    this.publish();
    if ((parseInt(g['9F27'], 16) >> 6) !== 2) { this.step('Decision', false, `card answered ${decodeCid(g['9F27'])} - transaction cannot go online`); return null; }
    // ICC data for the host (the host turns this into ISO 8583 DE55)
    const tags: Record<string, string> = {
      '9F26': g['9F26'], '9F27': g['9F27'], '9F10': g['9F10'], '9F37': this.cdolValues['9F37'], '9F36': g['9F36'], '95': this.tvr, '9A': date, '9C': txnType,
      '9F02': this.cdolValues['9F02'], '9F03': this.cdolValues['9F03'], '5F2A': this.term.currency, '9F1A': this.term.country, '82': t['82'], '84': t['84'],
      '9F33': this.term.capabilities, '9F34': this.cvmResult, '9F35': this.term.type, '9F09': this.term.appVersion, '5F34': t['5F34'], '9F1E': this.term.ifdSerial
    };
    const order = ['9F26', '9F27', '9F10', '9F37', '9F36', '95', '9A', '9C', '9F02', '9F03', '5F2A', '9F1A', '82', '84', '9F33', '9F34', '9F35', '9F09', '5F34', '9F1E'];
    return { iccField: `ICC=${tlvList(order.filter((k) => tags[k]).map((k) => [k, tags[k]] as [string, string]))};EM=05`, tags };
  }

  /** second GENERATE AC with the issuer's response (tag 91 + ARC).  approvedByHost = host response code 00. */
  secondGenerateAc(approvedByHost: boolean, iccReply: string | undefined): { result: 'TC' | 'AAC'; issuerAuth: 'PASSED' | 'FAILED' | 'NO RESPONSE' } {
    const s = this.snap;
    const rt = iccReply ? tlvMap(iccReply) : {};
    const have = !!rt['91'];
    const arc = rt['8A'] ?? (approvedByHost ? '3030' : '5933'); // 'Y3' = unable to go online
    const auth = (rt['91'] ?? '0000000000000000').padEnd(16, '0').slice(0, 16);
    const data = buildDolData(this.chip.profile.cdol2, { '8A': arc, '91': auth });
    const p1 = approvedByHost && have ? 0x40 : 0x00;
    const r = this.apdu(`80AE${hex(p1, 2)}00${hex(data.length / 2, 2)}${data}00`);
    let result: 'TC' | 'AAC' = 'AAC';
    if (r.sw === '9000') {
      const g = tlvMap(tlvMap(r.data)['77'] ?? '');
      result = (parseInt(g['9F27'], 16) >> 6) === 1 ? 'TC' : 'AAC';
      s.iad = decodeIad(g['9F10']);
      s.cid = g['9F27'];
    }
    const lab = this.chip.lab;
    s.arpcValid = have ? !!lab.arpcValid : null;
    s.arpc = lab.arpcReceived ?? '';
    s.csu = lab.csu ? decodeCsu(lab.csu) : null;
    s.secondAc = result;
    this.tsi = this.setBit(this.tsi, 0, 0x10);
    const auth2 = !have ? 'NO RESPONSE' : lab.arpcValid ? 'PASSED' : 'FAILED';
    this.step('Issuer authentication (ARPC)', !have ? false : !!lab.arpcValid,
      have ? `received ${lab.arpcReceived}, chip calculated ${lab.arpcExpected} -> ${lab.arpcValid ? 'VALID' : 'INVALID'}; CSU ${lab.csu} approve=${s.csu?.issuerApproves}` : 'no issuer authentication data in the host reply');
    this.step('Second GENERATE AC', result === 'TC', `ARC ${arc} -> card returned ${result}${result === 'TC' ? ' (transaction approved by chip)' : ''}; ATC ${this.chip.state.atc}, PIN tries ${this.chip.state.pin_try_counter}`);
    this.publish();
    return { result, issuerAuth: auth2 };
  }

  /** utility for the inspector: offline PIN test with VERIFY */
  verifyOfflinePin(pin: string): { sw: string; message: string } {
    const block = `2${pin.length.toString(16).toUpperCase()}${pin}`.padEnd(16, 'F');
    const r = this.apdu(`0020008008${block}`);
    this.publish();
    const m = r.sw === '9000' ? 'PIN verified by the chip' : r.sw.startsWith('63C') ? `wrong PIN - ${parseInt(r.sw.slice(3), 16)} tries left` : r.sw === '6983' ? 'PIN blocked' : r.sw === '6A88' ? 'this card has no offline PIN' : `SW ${r.sw}`;
    return { sw: r.sw, message: m };
  }
}

export const splitDol = splitDolData;
export const tlvBuild = tlv;
