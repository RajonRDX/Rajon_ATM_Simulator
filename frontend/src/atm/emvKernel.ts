import CryptoJS from 'crypto-js';
import { enforceDesOddParity, kcv, randomHex, tdesEcb, xorHex } from './crypto';
import type { EmvApduEntry, EmvChipProfile, EmvSessionSnapshot } from './types';

const HEX = CryptoJS.enc.Hex;
const DES_OPTS = { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.NoPadding };
const DEFAULT_MDK_AC = '0123456789ABCDEFFEDCBA9876543210';

function desEcb(key8Hex: string, block8Hex: string, decrypt = false): string {
  const key = HEX.parse(key8Hex);
  if (!decrypt) {
    return CryptoJS.DES.encrypt(HEX.parse(block8Hex), key, DES_OPTS).ciphertext.toString(HEX).toUpperCase();
  }
  const params = CryptoJS.lib.CipherParams.create({ ciphertext: HEX.parse(block8Hex) });
  return CryptoJS.DES.decrypt(params, key, DES_OPTS).toString(HEX).toUpperCase();
}

/** ISO/IEC 9797-1 Algorithm 3 Retail MAC with Method 2 padding (0x80 + 0x00s). Matches Host emv_core.py 100%. */
export function iso9797Alg3MacHex(key16Hex: string, dataHex: string): string {
  const kl = key16Hex.slice(0, 16);
  const kr = key16Hex.length >= 32 ? key16Hex.slice(16, 32) : kl;
  let padded = dataHex.toUpperCase() + '80';
  while (padded.length % 16 !== 0) padded += '00';
  let blk = '0000000000000000';
  for (let i = 0; i < padded.length; i += 16) {
    blk = desEcb(kl, xorHex(blk, padded.slice(i, i + 16)));
  }
  blk = desEcb(kr, blk, true);
  return desEcb(kl, blk);
}

/** EMV Book 2 Option A Unique Derived Key (UDK) fallback for standalone LOCAL mode. */
export function deriveIccUdkOptionA(mdkHex: string, pan: string, psn = '01'): string {
  const digits = pan.replace(/\D/g, '');
  const y = (digits + psn.padStart(2, '0')).slice(-16).padStart(16, '0');
  const yInv = xorHex(y, 'FFFFFFFFFFFFFFFF');
  const zl = tdesEcb(mdkHex, y);
  const zr = tdesEcb(mdkHex, yInv);
  return enforceDesOddParity(zl + zr);
}

/** EMV Common Session Key (CSK) from ICC MK_AC and 2-byte ATC. Matches Host emv_core.py 100%. */
export function deriveEmvSessionKey(iccMkHex: string, atcHex: string): string {
  const atc = atcHex.toUpperCase().padStart(4, '0');
  const rLeft = atc + 'F00000000000';
  const rRight = atc + '0F0000000000';
  const skL = tdesEcb(iccMkHex, rLeft);
  const skR = tdesEcb(iccMkHex, rRight);
  return enforceDesOddParity(skL + skR);
}

/** EMV ARPC Method 1: 3DES_ECB(SK_AC, ARQC XOR (ARC_ASCII || 000000000000)). */
export function computeArpcMethod1(skAcHex: string, arqcHex: string, arcAscii: string): string {
  const a0 = (arcAscii.charCodeAt(0) || 0x30).toString(16).padStart(2, '0').toUpperCase();
  const a1 = (arcAscii.charCodeAt(1) || 0x30).toString(16).padStart(2, '0').toUpperCase();
  const paddedArc = `${a0}${a1}000000000000`;
  const xored = xorHex(arqcHex.toUpperCase().padStart(16, '0'), paddedArc);
  return tdesEcb(skAcHex, xored);
}

export function tlvEncode(tagHex: string, valHex: string): string {
  const t = tagHex.trim().toUpperCase();
  let v = valHex.trim().toUpperCase();
  if (v.length % 2 !== 0) v = '0' + v;
  const n = v.length / 2;
  const l = n < 0x80 ? n.toString(16).padStart(2, '0') : `81${n.toString(16).padStart(2, '0')}`;
  return `${t}${l.toUpperCase()}${v}`;
}

export function tlvDecode(hexStr: string): Record<string, string> {
  const h = hexStr.replace(/\s/g, '').toUpperCase();
  const out: Record<string, string> = {};
  let i = 0;
  while (i + 2 <= h.length) {
    const b0 = parseInt(h.slice(i, i + 2), 16);
    if (b0 === 0x00 || b0 === 0xff) {
      i += 2;
      continue;
    }
    const tStart = i;
    i += 2;
    if ((b0 & 0x1f) === 0x1f) {
      while (i + 2 <= h.length) {
        const bn = parseInt(h.slice(i, i + 2), 16);
        i += 2;
        if ((bn & 0x80) === 0) break;
      }
    }
    const tag = h.slice(tStart, i);
    if (i + 2 > h.length) break;
    const lb = parseInt(h.slice(i, i + 2), 16);
    i += 2;
    let len = lb;
    if (lb & 0x80) {
      const nb = lb & 0x7f;
      len = parseInt(h.slice(i, i + nb * 2), 16);
      i += nb * 2;
    }
    const val = h.slice(i, i + len * 2);
    i += len * 2;
    out[tag] = val;
  }
  return out;
}

function track2EquivToAscii(tag57Hex: string): string {
  const clean = tag57Hex.toUpperCase().replace(/F+$/, '');
  if (!clean.includes('D')) return '';
  return `;${clean.replace('D', '=')}?`;
}

function buildLocalFallbackProfile(pan: string, name: string, expiry: string): EmvChipProfile {
  const cleanPan = pan.replace(/\D/g, '');
  const isVisa = cleanPan.startsWith('4');
  const aid = isVisa ? 'A0000000031010' : 'A0000000041010';
  const appLabel = isVisa ? 'VISA DEBIT' : 'MASTERCARD';
  const exp = (expiry || '3011').replace(/\D/g, '').padStart(4, '0').slice(0, 4);
  const iccMkAc = deriveIccUdkOptionA(DEFAULT_MDK_AC, cleanPan, '01');
  let t2 = `${cleanPan}D${exp}201${cleanPan.slice(-4)}00000`;
  if (t2.length % 2 !== 0) t2 += 'F';
  const panCn = cleanPan + (cleanPan.length % 2 ? 'F' : '');
  const nameHex = Array.from((name || 'CARDHOLDER').toUpperCase().slice(0, 26))
    .map((c) => c.charCodeAt(0).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  const sfi1Rec1 = tlvEncode('70', tlvEncode('5A', panCn) + tlvEncode('5F34', '01') + tlvEncode('5F20', nameHex) + tlvEncode('57', t2));
  const sfi1Rec2 = tlvEncode('70', tlvEncode('5F24', `${exp}30`) + tlvEncode('5F28', '0050') + tlvEncode('5F30', '0201') + tlvEncode('9F07', 'FF00'));
  const sfi2Rec1 = tlvEncode(
    '70',
    tlvEncode('8C', '9F02069F03069F1A0295055F2A029A039C019F3704') +
      tlvEncode('8D', '8A0295059F3704') +
      tlvEncode('8E', '0000000000000000420341031F00') +
      tlvEncode('9F0D', 'DC4000A800') +
      tlvEncode('9F0E', '0010000000') +
      tlvEncode('9F0F', 'DC4004F800')
  );
  return {
    pan: cleanPan,
    bin_prefix: cleanPan.slice(0, 6),
    pan_seq_no: '01',
    aid,
    app_label: appLabel,
    cardholder_name: (name || 'CARDHOLDER').toUpperCase(),
    expiry_yymmdd: `${exp}30`,
    aip_hex: '1C00',
    afl_hex: '0801020010010100',
    track2_equiv_hex: t2,
    cvm_list_hex: '0000000000000000420341031F00',
    cdol1_hex: '9F02069F03069F1A0295055F2A029A039C019F3704',
    cdol2_hex: '8A0295059F3704',
    iac_default: 'DC4000A800',
    iac_denial: '0010000000',
    iac_online: 'DC4004F800',
    atc: 1,
    last_online_atc: 0,
    pin_try_counter: 3,
    icc_mk_ac_hex: iccMkAc,
    icc_mk_ac_kcv: kcv(iccMkAc),
    mdk_ac_key_id: 'LOCAL_DEFAULT_MDK_AC',
    emv_records: { SFI1_REC1: sfi1Rec1, SFI1_REC2: sfi1Rec2, SFI2_REC1: sfi2Rec1 }
  };
}

export class EmvCardKernel {
  private profile: EmvChipProfile;
  private apdus: EmvApduEntry[] = [];
  private tvr = [0, 0, 0, 0, 0];
  private tsi = [0, 0];
  private cvmResults = '3F0000';
  private unHex = '00000000';
  private lastAtcHex = '0001';
  private lastSkAc = '';
  private lastSkKcv = '';
  private lastArqcHex = '';
  private lastDe55Hex = '';
  private lastArpcHex = '';
  private issuerAuthOk = false;
  private hostArqcVerified: boolean | null = null;
  private finalAcType: 'ARQC' | 'TC' | 'AAC' | '' = '';
  private finalAcHex = '';

  constructor(private pan: string, private name: string, private expiry: string) {
    this.profile = buildLocalFallbackProfile(pan, name, expiry);
  }

  private pushApdu(step: string, cmd: string, resp: string, sw: string, note: string) {
    this.apdus.push({ step, cmd, resp, sw, note });
  }

  private tvrHex(): string {
    return this.tvr.map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  }

  private tsiHex(): string {
    return this.tsi.map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  }

  async loadProfile(hostUrl: string | null): Promise<EmvChipProfile> {
    if (hostUrl) {
      try {
        const clean = this.pan.replace(/\D/g, '');
        const res = await fetch(`${hostUrl.replace(/\/$/, '')}/api/emv/chips/${encodeURIComponent(clean)}`);
        if (res.ok) {
          const data = (await res.json()) as EmvChipProfile;
          if (data && data.icc_mk_ac_hex) {
            this.profile = data;
          }
        }
      } catch {
        /* fallback to local chip profile */
      }
    }
    return this.profile;
  }

  /** EMV 4.4 Book 3 Sections 10.1, 10.2, 10.4: SELECT -> GPO -> READ RECORD -> GET DATA. */
  initiateAndReadRecords(): {
    aid: string;
    appLabel: string;
    atcHex: string;
    ptc: number;
    track2Ascii: string;
  } {
    this.apdus = [];
    this.tvr = [0, 0, 0, 0, 0];
    this.tsi = [0, 0];

    const p = this.profile;
    const aidLen = (p.aid.length / 2).toString(16).padStart(2, '0').toUpperCase();
    const labelHex = Array.from(p.app_label)
      .map((c) => c.charCodeAt(0).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
    const fci = tlvEncode('6F', tlvEncode('84', p.aid) + tlvEncode('A5', tlvEncode('50', labelHex)));
    this.pushApdu('SELECT AID', `00A40400${aidLen}${p.aid}00`, fci, '9000', `Selected ${p.app_label} (${p.aid})`);

    const gpoResp = tlvEncode('77', tlvEncode('82', p.aip_hex) + tlvEncode('94', p.afl_hex));
    this.pushApdu('GPO (Initiate)', '80A8000002830000', gpoResp, '9000', `AIP=${p.aip_hex} AFL=${p.afl_hex}`);

    // Read AEF records specified in AFL
    const recEntries: [string, string, string][] = [
      ['00B2010C00', p.emv_records?.SFI1_REC1 || '', 'SFI 1 Rec 1 (PAN, PSN, Name, Track 2 Tag 57)'],
      ['00B2020C00', p.emv_records?.SFI1_REC2 || '', 'SFI 1 Rec 2 (Expiry, Country, AUC, Service Code)'],
      ['00B2011400', p.emv_records?.SFI2_REC1 || '', 'SFI 2 Rec 1 (CDOL1, CDOL2, CVM List, IACs)']
    ];
    let tag57 = p.track2_equiv_hex;
    for (const [cmd, recHex, note] of recEntries) {
      if (!recHex) continue;
      this.pushApdu('READ RECORD', cmd, recHex, '9000', note);
      const outer = tlvDecode(recHex);
      if (outer['70']) {
        const inner = tlvDecode(outer['70']);
        if (inner['57']) tag57 = inner['57'];
      }
    }

    const atcHex = (p.atc || 1).toString(16).padStart(4, '0').toUpperCase();
    this.pushApdu('GET DATA (ATC)', '80CA9F3600', tlvEncode('9F36', atcHex), '9000', `Current ATC = ${p.atc}`);
    const ptcHex = (p.pin_try_counter ?? 3).toString(16).padStart(2, '0').toUpperCase();
    this.pushApdu('GET DATA (PTC)', '80CA9F1700', tlvEncode('9F17', ptcHex), '9000', `PIN Try Counter = ${p.pin_try_counter}`);

    // Processing Restrictions: Check Application Expiration Date (Tag 5F24)
    const now = new Date();
    const curYYMMDD =
      String(now.getFullYear()).slice(-2) +
      String(now.getMonth() + 1).padStart(2, '0') +
      String(now.getDate()).padStart(2, '0');
    if (p.expiry_yymmdd && curYYMMDD > p.expiry_yymmdd) {
      this.tvr[1] |= 0x40; // Expired application
    }
    // Online-only ATM: ODA not performed -> TVR Byte 1 Bit 8
    this.tvr[0] |= 0x80;

    return {
      aid: p.aid,
      appLabel: p.app_label,
      atcHex,
      ptc: p.pin_try_counter ?? 3,
      track2Ascii: track2EquivToAscii(tag57)
    };
  }

  /** EMV 4.4 Book 3 Sections 10.5, 10.7, 9.3.1: CVM -> TAA -> 1st GENERATE AC (ARQC) -> Build DE 55. */
  runFirstGenerateAc(opts: { amountMajor: number; txTypeHex: string; onlinePinEntered: boolean; atmId: string }): {
    de55Hex: string;
    arqcHex: string;
    atcHex: string;
    tvrHex: string;
    tsiHex: string;
    skKcv: string;
    apduLog: EmvApduEntry[];
  } {
    const p = this.profile;
    // Cardholder Verification (CVM List 8E): ATM uses Enciphered PIN verified online (42 03)
    if (opts.onlinePinEntered) {
      this.tvr[2] |= 0x04; // Online PIN entered
      this.tsi[0] |= 0x40; // Cardholder verification was performed
      this.cvmResults = '420300';
    } else {
      this.cvmResults = '3F0000';
    }

    // Terminal Risk Management performed (TSI Byte 1 Bit 4)
    this.tsi[0] |= 0x08;

    // Increment ICC Application Transaction Counter (ATC)
    p.atc = (p.atc || 0) + 1;
    const atcHex = p.atc.toString(16).padStart(4, '0').toUpperCase();
    this.lastAtcHex = atcHex;

    const now = new Date();
    const txDate =
      String(now.getFullYear()).slice(-2) +
      String(now.getMonth() + 1).padStart(2, '0') +
      String(now.getDate()).padStart(2, '0');
    const amt9F02 = String(Math.max(0, Math.round(opts.amountMajor * 100))).padStart(12, '0');
    const amt9F03 = '000000000000';
    const country9F1A = '0050'; // Bangladesh ISO 3166
    const currency5F2A = '0050'; // BDT ISO 4217
    const txType9C = opts.txTypeHex.padStart(2, '0').toUpperCase();
    const un9F37 = randomHex(4);
    this.unHex = un9F37;
    const tvrHex = this.tvrHex();

    // CDOL1 Input: 9F02(6) || 9F03(6) || 9F1A(2) || 95(5) || 5F2A(2) || 9A(3) || 9C(1) || 9F37(4)
    const cdol1Data = `${amt9F02}${amt9F03}${country9F1A}${tvrHex}${currency5F2A}${txDate}${txType9C}${un9F37}`;
    const lcHex = (cdol1Data.length / 2).toString(16).padStart(2, '0').toUpperCase();

    // Derive Session Key SK_AC and compute 8-byte ARQC (ISO 9797-1 Alg 3)
    const iadHex = '06010A03A00000';
    const cvrHex = '03A00000';
    const skAc = deriveEmvSessionKey(p.icc_mk_ac_hex, atcHex);
    const skKcv = kcv(skAc);
    const arqcHex = iso9797Alg3MacHex(skAc, `${cdol1Data}${p.aip_hex}${atcHex}`);
    const cidHex = '80'; // ARQC (Online Authorisation Requested)

    this.lastSkAc = skAc;
    this.lastSkKcv = skKcv;
    this.lastArqcHex = arqcHex;
    this.finalAcType = 'ARQC';
    this.finalAcHex = arqcHex;

    // Card Risk Management performed (TSI Byte 1 Bit 5)
    this.tsi[0] |= 0x20;
    const tsiHex = this.tsiHex();

    const genAcResp = tlvEncode(
      '77',
      tlvEncode('9F27', cidHex) + tlvEncode('9F36', atcHex) + tlvEncode('9F26', arqcHex) + tlvEncode('9F10', iadHex)
    );
    this.pushApdu(
      '1st GENERATE AC (ARQC)',
      `80AE8000${lcHex}${cdol1Data}00`,
      genAcResp,
      '9000',
      `ARQC=${arqcHex} ATC=${atcHex} SK_KCV=${skKcv}`
    );

    // Assemble production ISO 8583 DE 55 BER-TLV payload
    const de55Hex =
      tlvEncode('9F26', arqcHex) +
      tlvEncode('9F27', cidHex) +
      tlvEncode('9F10', iadHex) +
      tlvEncode('9F37', un9F37) +
      tlvEncode('9F36', atcHex) +
      tlvEncode('95', tvrHex) +
      tlvEncode('9A', txDate) +
      tlvEncode('9C', txType9C) +
      tlvEncode('9F02', amt9F02) +
      tlvEncode('5F2A', currency5F2A) +
      tlvEncode('82', p.aip_hex) +
      tlvEncode('9F1A', country9F1A) +
      tlvEncode('9F03', amt9F03) +
      tlvEncode('9F33', '6040C8') +
      tlvEncode('9F34', this.cvmResults) +
      tlvEncode('9F35', '14') +
      tlvEncode('5F34', p.pan_seq_no || '01') +
      tlvEncode('9B', tsiHex) +
      tlvEncode('57', p.track2_equiv_hex);

    this.lastDe55Hex = de55Hex;
    return { de55Hex, arqcHex, atcHex, tvrHex, tsiHex, skKcv, apduLog: [...this.apdus] };
  }

  /** EMV 4.4 Book 3 Sections 10.9 & 10.11: EXTERNAL AUTHENTICATE (Tag 91) + 2nd GENERATE AC (TC / AAC). */
  completeOnlineAndSecondGenAc(
    arcAscii: string,
    tag91ValueHex: string | null,
    hostArqcVerified?: boolean
  ): {
    issuerAuthOk: boolean;
    finalCryptogramType: 'TC' | 'AAC';
    finalCryptogramHex: string;
    tsiHex: string;
    tvrHex: string;
  } {
    this.hostArqcVerified = hostArqcVerified ?? null;
    const arc = (arcAscii || '05').slice(0, 2);

    // 1. EXTERNAL AUTHENTICATE (00 82 00 00 Lc <Tag91>)
    if (tag91ValueHex && tag91ValueHex.length >= 16 && this.lastSkAc) {
      const rxArpc = tag91ValueHex.slice(0, 16).toUpperCase();
      const expectedArpc = computeArpcMethod1(this.lastSkAc, this.lastArqcHex, arc);
      const ok = rxArpc === expectedArpc;
      this.issuerAuthOk = ok;
      this.lastArpcHex = rxArpc;
      this.tsi[0] |= 0x10; // Issuer authentication was performed
      if (!ok) this.tvr[4] |= 0x40; // Issuer authentication failed
      const lc = (tag91ValueHex.length / 2).toString(16).padStart(2, '0').toUpperCase();
      this.pushApdu(
        'EXTERNAL AUTHENTICATE',
        `00820000${lc}${tag91ValueHex.toUpperCase()}`,
        '',
        ok ? '9000' : '6300',
        ok ? `Host ARPC verified (${rxArpc})` : `ARPC mismatch RX=${rxArpc} EXP=${expectedArpc}`
      );
    }

    // 2. 2nd GENERATE AC: Request TC (P1=40) if Host approved (ARC='00'), else AAC (P1=00)
    const approve = arc === '00';
    const p1 = approve ? '40' : '00';
    const finalType: 'TC' | 'AAC' = approve ? 'TC' : 'AAC';
    const a0 = (arc.charCodeAt(0) || 0x30).toString(16).padStart(2, '0').toUpperCase();
    const a1 = (arc.charCodeAt(1) || 0x30).toString(16).padStart(2, '0').toUpperCase();
    const cdol2Data = `${a0}${a1}${this.tvrHex()}${this.unHex}`;
    const lc2 = (cdol2Data.length / 2).toString(16).padStart(2, '0').toUpperCase();
    const finalAc = this.lastSkAc
      ? iso9797Alg3MacHex(this.lastSkAc, `${cdol2Data}${this.profile.aip_hex}${this.lastAtcHex}03A00000`)
      : '0000000000000000';
    const cid2 = approve ? '40' : '00';
    this.finalAcType = finalType;
    this.finalAcHex = finalAc;

    const resp2 = tlvEncode(
      '77',
      tlvEncode('9F27', cid2) + tlvEncode('9F36', this.lastAtcHex) + tlvEncode('9F26', finalAc)
    );
    this.pushApdu(
      `2nd GENERATE AC (${finalType})`,
      `80AE${p1}00${lc2}${cdol2Data}00`,
      resp2,
      '9000',
      `Final ${finalType}=${finalAc} ARC='${arc}'`
    );

    return {
      issuerAuthOk: this.issuerAuthOk,
      finalCryptogramType: finalType,
      finalCryptogramHex: finalAc,
      tsiHex: this.tsiHex(),
      tvrHex: this.tvrHex()
    };
  }

  async syncChipStateToHost(hostUrl: string | null): Promise<void> {
    if (!hostUrl) return;
    try {
      await fetch(`${hostUrl.replace(/\/$/, '')}/api/emv/chips/${encodeURIComponent(this.profile.pan)}/sync-state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ atc: this.profile.atc, pin_try_counter: this.profile.pin_try_counter })
      });
    } catch {
      /* ignore offline */
    }
  }

  snapshot(): EmvSessionSnapshot {
    return {
      pan: this.profile.pan,
      aid: this.profile.aid,
      appLabel: this.profile.app_label,
      atcHex: this.lastAtcHex,
      atcInt: this.profile.atc,
      ptc: this.profile.pin_try_counter,
      aipHex: this.profile.aip_hex,
      tvrHex: this.tvrHex(),
      tsiHex: this.tsiHex(),
      cvmResultsHex: this.cvmResults,
      iccMkAcKcv: this.profile.icc_mk_ac_kcv,
      mdkKeyId: this.profile.mdk_ac_key_id || 'DEFAULT_MDK_AC',
      sessionKeyKcv: this.lastSkKcv,
      arqcHex: this.lastArqcHex,
      arpcHex: this.lastArpcHex,
      hostArqcVerified: this.hostArqcVerified,
      issuerAuthOk: this.issuerAuthOk,
      finalAcType: this.finalAcType,
      finalAcHex: this.finalAcHex,
      de55Hex: this.lastDe55Hex,
      track2EquivHex: this.profile.track2_equiv_hex,
      apdus: [...this.apdus],
      ts: new Date().toISOString()
    };
  }
}
