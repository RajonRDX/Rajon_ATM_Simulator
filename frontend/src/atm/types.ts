import type { ChipProfile } from './chip'; // [atm_chip]
import type { ChipSessionSnapshot } from './emvCcdKernel'; // [atm_chip]
export type Mode = 'IN_SERVICE' | 'OUT_OF_SERVICE' | 'SUPERVISOR';

export type Phase =
  | 'IDLE'
  | 'CARD_READ'
  | 'PIN'
  | 'ACCT_SELECT'
  | 'MENU'
  | 'AMOUNT'
  | 'RECEIPT_OPT'
  | 'TRANSFER_ACCT'
  | 'TRANSFER_AMT'
  | 'DEPOSIT'
  | 'OLDPIN'
  | 'NEWPIN'
  | 'NEWPIN2'
  | 'PROCESSING'
  | 'INFO'
  | 'RESULT'
  | 'TAKE_CARD'
  | 'TAKE_CASH'
  | 'TAKE_RECEIPT'
  | 'THANKS'
  | 'CAPTURED';

export type EntryModePref = '05' | '07' | '02' | '80';

export interface EmvFaultConfig {
  chipFail: boolean;
  badArqc: boolean;
  staleAtc: boolean;
  tvrPreset: 'CLEAN' | 'CVM_FAIL' | 'PIN_LIMIT' | 'EXPIRED';
}

export type FaultId = 'CASH_JAM' | 'PRINTER_PAPER' | 'CARD_READER' | 'HOST_DOWN' | 'DEPOSIT_JAM';

export type FdkId = 'A' | 'B' | 'C' | 'D' | 'F' | 'G' | 'H' | 'I';

export interface CardInfo {
  pan: string;
  name: string;
  expiry: string;
  track2: string;
}

export interface Cassette {
  id: number;
  label: string;
  denom: number;
  count: number;
  initial: number;
  dispensed: number;
  low: number;
  /** notes the cassette can hold (deposit stops accepting when full) */
  capacity?: number;
  /** notes stacked into this cassette by cash deposits since the last replenish */
  deposited?: number;
  /** cassette taken out of service (jam / removed) - host must not dispense from it */
  disabled?: boolean;
}

/** A card the customer saved in the wallet. Never holds the PIN. */
export interface WalletCard {
  pan: string;
  name: string;
  expiry: string;
  addedAt: string;
  /** magstripe discretionary data (CVV1 + filler) issued by the host; never shown */
  track2dd?: string;
  /** EMV 4.4 CCD chip personalisation received from the host (keeps ATC / PIN try counters) */
  chip?: ChipProfile;
  hostOrigin?: 'RAJON_HOST' | 'WAY4_PEER' | 'LOCAL';
  isOffUs?: boolean;
  bankCode?: string;
  accountNumber?: string;
  hasEmvChip?: boolean;
}

export type DepositStatus = 'IDLE' | 'ACCEPTING' | 'COUNTING' | 'REVIEW' | 'STACKING' | 'RETURNING'; // [atm_deposit_flow_fix]

export interface DepositState {
  status: DepositStatus;
  /** notes counted in escrow, per denomination */
  notes: Record<number, number>;
  /** damaged / unrecognised notes returned during this deposit */
  rejected: number;
  id: number;
  startedAt: number;
}

export interface ReceiptRecord {
  id: number;
  ts: string;
  title: string;
  plain: string[];
  rows: import('./receipt').RLine[];
  cols: number;
  hostFormatted: boolean;
}

export interface JournalRow {
  id: number;
  ts: string;
  level: 'INFO' | 'WARN' | 'ERR' | 'TX';
  text: string;
}

export interface CashLogRow {
  id: number;
  ts: string;
  event: 'DISPENSE' | 'RETRACT' | 'REVERSAL' | 'REPLENISH' | 'CONFIG' | 'CLEAR' | 'DEPOSIT';
  card: string;
  amount: number;
  notes: [number, number, number, number];
  status: string;
  detail: string;
  /** deposit only: counted notes per denomination */
  denoms?: Record<number, number>;
}

export interface TraceRow {
  id: number;
  ts: string;
  dir: 'ATM→HOST' | 'HOST→ATM';
  cls: string;
  summary: string;
  raw: string;
  hex: string;
}

export interface KeyEntry {
  name: 'TMK' | 'TPK' | 'TAK';
  clear: string;
  kcv: string;
  valid: boolean;
  method: string;
  updated: string;
}

export interface Account {
  pan: string;
  name: string;
  expiry: string;
  pin: string;
  balance: number;
  status: 'ACTIVE' | 'BLOCKED';
  badTries: number;
  history: { t: string; desc: string; amount: number; bal: number }[];
}

export interface HostState {
  accounts: Account[];
  tmk: string;
  tpk: string;
  tak: string;
  pending: Record<string, { pan: string; amount: number }>;
  counter: number;
}

export interface ResultInfo {
  ok: boolean;
  title: string;
  lines: string[];
  canContinue: boolean;
}

export interface InfoScreen {
  title: string;
  lines: string[];
}

export type DispenserStatus = 'IDLE' | 'COUNTING' | 'PRESENTED' | 'TAKEN' | 'RETRACTING';
export type DispenserKind = 'DISPENSE' | 'RETURN';
export type ReceiptStatus = 'NONE' | 'PRINTING' | 'PRESENTED' | 'TAKEN' | 'CUT';
export type CardSlot = 'EMPTY' | 'INSERTING' | 'INSIDE' | 'EJECTED';

export interface EmvApduEntry {
  step: string;
  cmd: string;
  resp: string;
  sw: string;
  note: string;
}

export interface EmvChipProfile {
  pan: string;
  bin_prefix: string;
  pan_seq_no: string;
  aid: string;
  app_label: string;
  cardholder_name: string;
  expiry_yymmdd: string;
  aip_hex: string;
  afl_hex: string;
  track2_equiv_hex: string;
  cvm_list_hex: string;
  cdol1_hex: string;
  cdol2_hex: string;
  iac_default: string;
  iac_denial: string;
  iac_online: string;
  atc: number;
  last_online_atc: number;
  pin_try_counter: number;
  icc_mk_ac_hex: string;
  icc_mk_ac_kcv: string;
  mdk_ac_key_id?: string | null;
  emv_records?: Record<string, string>;
}

export interface EmvSessionSnapshot {
  pan: string;
  aid: string;
  appLabel: string;
  atcHex: string;
  atcInt: number;
  ptc: number;
  aipHex: string;
  tvrHex: string;
  tsiHex: string;
  cvmResultsHex: string;
  iccMkAcKcv: string;
  mdkKeyId: string;
  sessionKeyKcv: string;
  arqcHex: string;
  arpcHex: string;
  hostArqcVerified: boolean | null;
  issuerAuthOk: boolean;
  finalAcType: 'ARQC' | 'TC' | 'AAC' | '';
  finalAcHex: string;
  de55Hex: string;
  track2EquivHex: string;
  apdus: EmvApduEntry[];
  ts: string;
}

export interface AtmState {
  atmId: string;
  bankName: string;
  terminalName: string;
  location: string;
  city: string;
  luno: string;
  mode: Mode;
  phase: Phase;
  banner: string;
  card: CardInfo | null;
  cardSlot: CardSlot;
  pinLen: number;
  amount: string;
  newPinLen: number;
  result: ResultInfo | null;
  info: InfoScreen | null;
  dispenser: {
    status: DispenserStatus;
    notes: { denom: number; count: number }[];
    id: number;
    kind: DispenserKind;
    /** per-cassette notes that were picked (cassette 1..4) */
    picked: number[];
    startedAt: number;
    durationMs: number;
  };
  deposit: DepositState;
  depositBin: Record<number, number>;
  wallet: WalletCard[];
  /** live EMV 4.4 CCD chip session (APDU log, kernel steps, cryptogram ...) */
  chip: ChipSessionSnapshot;
  /** simulate a damaged chip: the next read falls back to the magstripe */
  chipFail: boolean;
  entryModePref: EntryModePref;
  emvFaults: EmvFaultConfig;
  requireAcctSelect: boolean;
  selectedAcctType: '00' | '10' | '20' | '30';
  transferTarget: string;
  /** Terminal Encryption Key (optional): when present Track 2 is sent encrypted ('TEK1:<hex>') */
  tek: { clear: string; kcv: string } | null;
  receipt: {
    status: ReceiptStatus;
    lines: string[];
    rows: import('./receipt').RLine[];
    cols: number;
    id: number;
  };
  receipts: ReceiptRecord[];
  cassettes: Cassette[];
  rejectBin: number;
  cashLog: CashLogRow[];
  journal: JournalRow[];
  trace: TraceRow[];
  keys: Record<'TMK' | 'TPK' | 'TAK', KeyEntry>;
  faults: Record<FaultId, boolean>;
  retained: string[];
  hostMode: 'LOCAL' | 'HTTP';
  hostUrl: string;
  hostOnline: boolean;
  txCount: number;
  emv: EmvSessionSnapshot | null;
  emvHistory: EmvSessionSnapshot[];
}
