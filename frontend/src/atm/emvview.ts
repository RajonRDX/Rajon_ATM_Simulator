// emvview.ts - small helpers for the chip inspector UI
import { TAG_NAMES, decodeCvmList, decodeIad, parseTlv } from './emvcore';

export { TAG_NAMES };

export function decodeCvm(hex: string): string {
  try {
    const d = decodeCvmList(hex);
    return d.rules.map((r) => `${r.method} (${r.condition})${r.applyNextIfFails ? ' -> next if fails' : ''}`).join(' | ');
  } catch { return ''; }
}

export function decodeIadSafe(hex: string): string {
  try {
    const d = decodeIad(hex);
    return d.valid && 'cci' in d ? `CCI ${d.cci} DKI ${d.dki} CVR ${d.cvr}` : '';
  } catch { return ''; }
}

export function parseTlvSafe(hex: string) {
  try { return parseTlv(hex); } catch { return []; }
}
