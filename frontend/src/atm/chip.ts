// chip.ts - the EMV chip on the card (ICC emulator).
// Handles ISO 7816 / EMV command APDUs exactly like a contact chip card personalised by the issuer host:
//   SELECT (PSE / AID), GET PROCESSING OPTIONS, READ RECORD, GET DATA, VERIFY (offline plaintext PIN), GENERATE AC (x2).
// All key operations (ICC master key -> session key, ATC, PIN try counter, cryptogram, ARPC check) happen here, in the ATM.
import {
  acInputData, applicationCryptogram, arpcMethod2, buildIad, decodeCsu, deriveSessionKey, encodeCvr, hexBytes, bytesHex, parseDol, parseTlv, splitDolData,
  tlv, tlvList, tlvMap
} from './emvcore';

export interface ChipState {
  atc: number;
  pin_try_counter: number;
  last_online_atc: number;
  last_online_not_completed: boolean;
  issuer_auth_failed_prev: boolean;
  go_online_next: boolean;
  app_blocked: boolean;
  card_blocked: boolean;
}

export interface ChipProfile {
  version: number;
  profile: string;
  scheme: string;
  aid: string;
  label: string;
  pan: string;
  psn: string;
  expiry: string;
  expiry_date: string;
  service_code: string;
  cardholder_name: string;
  aip: string;
  afl: string;
  records: Record<string, string>;
  pdol: string;
  cdol1: string;
  cdol2: string;
  cvm_list: string;
  dki: string;
  cci: string;
  offline_pin: string | null;
  pin_try_limit: number;
  icc_mk: string;
  icc_mk_kcv: string;
  key_tags: Record<string, string>;
  state: ChipState;
}

export interface ApduResult {
  data: string;
  sw: string;
  label: string; // human description of the command
}

const PSE = '315041592E5359532E4444463031'; // "1PAY.SYS.DDF01"
const ok = (data = ''): { data: string; sw: string } => ({ data, sw: '9000' });
const err = (sw: string) => ({ data: '', sw });

interface Pending {
  atc: string;
  sk: string;
  arqc: string;
  cdol1Tags: Record<string, string>;
  aip: string;
  tvr: string;
}

export class ChipCard {
  state: ChipState;
  private selected: 'NONE' | 'PSE' | 'APP' = 'NONE';
  private gpoDone = false;
  private pending: Pending | null = null;
  /** last card-side crypto detail, shown by the chip inspector (lab mode) */
  lab: { sessionKey?: string; mk?: string; input?: string; arqc?: string; arpcExpected?: string; arpcReceived?: string; arpcValid?: boolean; csu?: string } = {};

  constructor(public readonly profile: ChipProfile) {
    this.state = { ...profile.state };
  }

  /** power-on / card reset: ATR (T=0, direct convention) */
  reset(): { atr: string } {
    this.selected = 'NONE';
    this.gpoDone = false;
    this.pending = null;
    return { atr: '3B6F00FF00' + '8031E06B' + '07' + '00000000' };
  }

  transmit(apduHex: string): ApduResult {
    const b = hexBytes(apduHex);
    if (b.length < 4) return { ...err('6700'), label: 'MALFORMED APDU' };
    const [cla, ins, p1, p2] = b;
    const lc = b.length > 5 ? b[4] : 0;
    const body = bytesHex(b.slice(5, 5 + lc));
    const done = (label: string, r: { data: string; sw: string }): ApduResult => ({ ...r, label });
    if (cla !== 0x00 && cla !== 0x80) return done('UNKNOWN CLASS', err('6E00'));
    try {
      switch (ins) {
        case 0xa4: return done('SELECT', this.select(p1, body));
        case 0xb2: return done(`READ RECORD SFI ${p2 >> 3} REC ${p1}`, this.readRecord(p1, p2));
        case 0xa8: return done('GET PROCESSING OPTIONS', this.gpo(body));
        case 0xca: return done(`GET DATA ${bytesHex([p1, p2])}`, this.getData(bytesHex([p1, p2])));
        case 0x20: return done('VERIFY (offline plaintext PIN)', this.verify(p2, body));
        case 0xae: return done(`GENERATE AC (${({ 0x00: 'AAC', 0x40: 'TC', 0x80: 'ARQC' } as Record<number, string>)[p1 & 0xc0] ?? '?'} requested)`, this.generateAc(p1, body));
        default: return done('INS NOT SUPPORTED', err('6D00'));
      }
    } catch (e) {
      return done('CARD ERROR ' + (e instanceof Error ? e.message : String(e)), err('6F00'));
    }
  }

  // ---------------------------------------------------------------- commands
  private select(p1: number, name: string): { data: string; sw: string } {
    if (this.state.card_blocked) return err('6A81'); // card blocked
    if (name === PSE) {
      this.selected = 'PSE';
      return ok(tlv('6F', tlv('84', PSE) + tlv('A5', tlv('88', '01') + tlv('5F2D', '656E') + tlv('9F11', '01'))));
    }
    if (name === this.profile.aid || (p1 === 0x04 && this.profile.aid.startsWith(name))) {
      if (this.state.app_blocked) return err('6283'); // application blocked
      this.selected = 'APP';
      this.gpoDone = false;
      this.pending = null;
      const lab = this.profile.label.split('').map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('').toUpperCase();
      return ok(tlv('6F', tlv('84', this.profile.aid) + tlv('A5', tlv('50', lab) + tlv('87', '01') + tlv('9F38', this.profile.pdol) + tlv('5F2D', '656E') + tlv('9F11', '01') + tlv('9F12', lab))));
    }
    return err('6A82'); // file not found
  }

  private readRecord(rec: number, p2: number): { data: string; sw: string } {
    if (this.selected === 'NONE') return err('6985');
    const sfi = p2 >> 3;
    const r = this.profile.records[`${sfi}:${rec}`];
    if (!r) return err(sfi >= 1 && sfi <= 3 ? '6A83' : '6A82');
    return ok(r);
  }

  private gpo(body: string): { data: string; sw: string } {
    if (this.selected !== 'APP') return err('6985');
    const t = parseTlv(body);
    if (!t.length || t[0].tag !== '83') return err('6700');
    const need = parseDol(this.profile.pdol).reduce((a, [, n]) => a + n, 0);
    if (t[0].length !== need) return err('6700');
    this.gpoDone = true;
    return ok(tlv('77', tlv('82', this.profile.aip) + tlv('94', this.profile.afl)));
  }

  private getData(tag: string): { data: string; sw: string } {
    if (tag === '9F36') return ok('9F3602' + this.state.atc.toString(16).padStart(4, '0').toUpperCase());
    if (tag === '9F17') return ok('9F1701' + this.state.pin_try_counter.toString(16).padStart(2, '0').toUpperCase());
    if (tag === '9F13') return ok('9F1302' + this.state.last_online_atc.toString(16).padStart(4, '0').toUpperCase());
    return err('6A88');
  }

  /** VERIFY: plain-text PIN block "2L PPPP FFFF..." (ISO format 2) */
  private verify(p2: number, body: string): { data: string; sw: string } {
    if (p2 !== 0x80) return err('6A86');
    if (!this.profile.offline_pin) return err('6A88'); // no offline PIN personalised on this card
    if (this.state.pin_try_counter <= 0) return err('6983'); // authentication blocked
    if (body.length !== 16 || body[0] !== '2') return err('6700');
    const len = parseInt(body[1], 16);
    const pin = body.slice(2, 2 + len);
    if (pin === this.profile.offline_pin) {
      this.state.pin_try_counter = this.profile.pin_try_limit;
      return ok();
    }
    this.state.pin_try_counter -= 1;
    return err('63C' + this.state.pin_try_counter.toString(16).toUpperCase());
  }

  private generateAc(p1: number, body: string): { data: string; sw: string } {
    if (!this.gpoDone) return err('6985');
    const req = p1 & 0xc0;
    if (req === 0xc0) return err('6A86');
    if (this.pending && req !== 0x80) return this.secondAc(req, body);
    return this.firstAc(req, body);
  }

  private cvrCommon(): { pinTryNibble: number; lastOnlineNotCompleted: boolean; goOnlineNextSet: boolean } {
    return { pinTryNibble: this.state.pin_try_counter, lastOnlineNotCompleted: this.state.last_online_not_completed, goOnlineNextSet: this.state.go_online_next };
  }

  private firstAc(req: number, data: string): { data: string; sw: string } {
    const need = parseDol(this.profile.cdol1).reduce((a, [, n]) => a + n, 0);
    if (data.length !== need * 2) return err('6700');
    if (this.state.atc >= 0xffff) return err('6985');
    const cd = splitDolData(this.profile.cdol1, data);
    this.state.atc += 1;
    const atc = this.state.atc.toString(16).padStart(4, '0').toUpperCase();
    const mkSk = deriveSessionKey(this.profile.icc_mk, atc);

    // card risk management: terminal asked for AAC / card blocked / PIN try limit -> AAC, else go online (ARQC)
    let type: 'AAC' | 'ARQC' = 'ARQC';
    let pinExceeded = this.state.pin_try_counter <= 0 && !!this.profile.offline_pin;
    if (req === 0x00 || this.state.app_blocked) type = 'AAC';
    const cvr = encodeCvr({
      ac2: 'NOT_REQ', ac1: type, issuerAuthNotPerformed: true,
      pinTryExceeded: pinExceeded, ...this.cvrCommon()
    });
    const iad = buildIad(this.profile.dki, cvr, '0000000000000000', this.profile.cci);
    const tags: Record<string, string> = { ...cd, '82': this.profile.aip, '9F36': atc, '9F10': iad };
    const input = acInputData(tags);
    const ac = applicationCryptogram(mkSk, input);
    const cid = type === 'AAC' ? '00' : '80';
    this.pending = type === 'ARQC' ? { atc, sk: mkSk, arqc: ac, cdol1Tags: cd, aip: this.profile.aip, tvr: cd['95'] } : null;
    if (type === 'ARQC') this.state.last_online_not_completed = true;
    this.lab = { sessionKey: mkSk, mk: this.profile.icc_mk, input, arqc: ac };
    return ok(tlv('77', tlvList([['9F27', cid], ['9F36', atc], ['9F26', ac], ['9F10', iad]])));
  }

  private secondAc(req: number, data: string): { data: string; sw: string } {
    const p = this.pending!;
    const need = parseDol(this.profile.cdol2).reduce((a, [, n]) => a + n, 0);
    if (data.length !== need * 2) return err('6700');
    const d2 = splitDolData(this.profile.cdol2, data);
    const arc = d2['8A'];
    const auth = (d2['91'] ?? '').toUpperCase();
    const arpcRx = auth.slice(0, 8);
    const csu = auth.slice(8, 16);
    const expected = arpcMethod2(p.sk, p.arqc, csu);
    const valid = auth.length >= 16 && arpcRx === expected;
    this.lab = { ...this.lab, arpcExpected: expected, arpcReceived: arpcRx, arpcValid: valid, csu };
    let approve = false;
    if (valid) {
      const c = decodeCsu(csu);
      if (c.updatePinTryCounter) this.state.pin_try_counter = c.pinTryCounter;
      if (c.cardBlock) this.state.card_blocked = true;
      if (c.applicationBlock) this.state.app_blocked = true;
      this.state.go_online_next = c.setGoOnlineNext;
      approve = c.issuerApproves && req === 0x40 && arc === '3030';
      this.state.last_online_atc = parseInt(p.atc, 16);
    }
    this.state.issuer_auth_failed_prev = !valid;
    this.state.last_online_not_completed = false;
    const type: 'TC' | 'AAC' = approve ? 'TC' : 'AAC';
    const cvr = encodeCvr({
      ac2: type, ac1: 'ARQC', issuerAuthNotPerformed: false, issuerAuthFailed: !valid, ...this.cvrCommon(), goOnlineNextSet: this.state.go_online_next
    });
    const iad = buildIad(this.profile.dki, cvr, '0000000000000000', this.profile.cci);
    const tags: Record<string, string> = { ...p.cdol1Tags, '82': p.aip, '9F36': p.atc, '9F10': iad };
    const ac = applicationCryptogram(p.sk, acInputData(tags));
    this.pending = null;
    return ok(tlv('77', tlvList([['9F27', approve ? '40' : '00'], ['9F36', p.atc], ['9F26', ac], ['9F10', iad]])));
  }
}

export const tlvToMap = tlvMap;
