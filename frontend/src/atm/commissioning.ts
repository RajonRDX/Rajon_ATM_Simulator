// commissioning.ts - [atm_commissioning_v4] shared types + the TEST / PRODUCTION operating manuals.
// Pure module: no engine / React imports (the engine imports the types from here).

export type CommMode = 'TEST' | 'PRODUCTION';

export interface HostKeyTag {
  role: string;
  key_identifier: string;
  resolved_identifier: string;
  kcv: string;
  status: string;
  key_type: string;
  provider_type: string;
  type_code: string;
  verified: boolean;
  source: string;
  warnings: string[];
  error: string;
}

export interface ChecklistItem {
  id: string;
  title: string;
  status: 'PASS' | 'FAIL' | 'WARN' | 'INFO';
  detail: string;
  fix: string;
}

export interface HostProfile {
  ok: boolean;
  atm_id: string;
  luno: string;
  terminal_name: string;
  institution_name: string;
  institution_code: string;
  acquirer_id: string;
  location: string;
  city: string;
  terminal_status: string;
  hsm_mode: string;
  keys: Record<string, HostKeyTag>;
  checklist: ChecklistItem[];
  fail_count: number;
  ready_for_production: boolean;
  ready_for_test: boolean;
  policy: { test_key_release_allowed: boolean };
  commissioning: { state: string; mode?: string; updated_at?: string };
  cassettes: unknown[];
  generated_at: string;
}

export interface LoadedKey {
  clear: string;
  kcv: string;
  id: string;
}

export type TestKeysResult =
  | { ok: true; keys: Record<'TMK' | 'TPK' | 'TAK', LoadedKey>; tek: LoadedKey | null; hsmMode: string; warning: string }
  | { ok: false; error: string; status: number };

export interface VerifyRow {
  role: string;
  key_identifier: string;
  host_kcv: string;
  atm_kcv: string;
  match: boolean;
}

export interface StepResult {
  ok: boolean;
  message: string;
  rows?: VerifyRow[];
}

const MODE_KEY = 'qcash-atm3d.comm.mode.v1';

export function loadCommMode(): CommMode {
  try {
    return localStorage.getItem(MODE_KEY) === 'PRODUCTION' ? 'PRODUCTION' : 'TEST';
  } catch {
    return 'TEST';
  }
}

export function saveCommMode(m: CommMode): void {
  try {
    localStorage.setItem(MODE_KEY, m);
  } catch {
    /* storage unavailable */
  }
}

export function cleanHex(s: string): string {
  return (s || '').replace(/[\s\-:]/g, '').toUpperCase();
}

// ---------------------------------------------------------------------------------------------
// MANUALS
// ---------------------------------------------------------------------------------------------
export interface ManualCtx {
  atmId: string;
  luno: string;
  bankName: string;
  hostUrl: string;
  profile?: HostProfile | null;
}

export interface ManualSection {
  title: string;
  steps: string[];
  note?: string;
}

export interface Manual {
  mode: CommMode;
  title: string;
  subtitle: string;
  live: boolean;
  sections: ManualSection[];
}

function tagLine(ctx: ManualCtx, role: 'TMK' | 'TPK' | 'TAK' | 'TEK'): string {
  const k = ctx.profile?.keys?.[role];
  if (!k || !k.key_identifier) return `${role}: <not tagged yet>`;
  return `${role}: ${k.key_identifier}${k.kcv ? ` (KCV ${k.kcv})` : ''}${k.status ? ` · ${k.status}` : ''}`;
}

function hostChecklistLines(ctx: ManualCtx): string[] {
  const items = ctx.profile?.checklist;
  if (!items || items.length === 0) return [];
  return items
    .filter((c) => c.status === 'FAIL' || c.status === 'WARN')
    .map((c) => `[${c.status}] ${c.title}${c.detail ? ' - ' + c.detail : ''}${c.fix ? ' → FIX: ' + c.fix : ''}`);
}

export function buildManual(mode: CommMode, ctx: ManualCtx): Manual {
  const live = Boolean(ctx.profile);
  const id = ctx.atmId || '<ATM ID>';
  const luno = ctx.luno || '<LUNO>';
  const hostOpen = hostChecklistLines(ctx);
  const hostNow: ManualSection | null = live
    ? {
        title: 'Live Host status for this terminal (read just now)',
        steps:
          hostOpen.length > 0
            ? hostOpen
            : ['All Host-side checks passed (no FAIL / WARN items).'],
        note: `Host HSM mode: ${ctx.profile?.hsm_mode ?? '-'} · commissioning state on Host: ${ctx.profile?.commissioning?.state ?? 'NOT_COMMISSIONED'}`
      }
    : null;

  if (mode === 'TEST') {
    const sections: ManualSection[] = [
      {
        title: '0. What TEST mode is (and is not)',
        steps: [
          'TEST mode is a LAB shortcut: you do NOT type any key components. The Host releases the clear TMK / TPK / TAK (and TEK if tagged) that are TAGGED to this ATM, and the ATM loads them directly.',
          'Every key is re-checked on the ATM: the KCV of each loaded key must equal the KCV the Host holds. If a key cannot be proven identical, nothing is marked valid.',
          'Use it for development, demos and regression tests. NEVER point a TEST-mode ATM at a bank or production Host: clear keys travel over the link. The Host refuses TEST mode when ATM_TEST_KEY_RELEASE is off or APP_ENV=production.'
        ]
      },
      {
        title: `1. HOST end - what must be tagged for ${id}`,
        steps: [
          'Host › HSM Keys Management: have three DIFFERENT, ACTIVE keys - a TMK (type TMK), a PIN key (type AWK/TPK) and a MAC key (type TAK). For TEST mode the Host must be able to read each key value (stored clear value or an HSM that returns it). Optional: a TEK for Track-2 encryption.',
          `Host › ATM Terminal Builder: create the terminal (ATM ID ${id}, LUNO ${luno}, bank / institution, acquirer ID) and TAG the keys to it:`,
          '   • ' + tagLine(ctx, 'TMK'),
          '   • ' + tagLine(ctx, 'TPK'),
          '   • ' + tagLine(ctx, 'TAK'),
          '   • ' + tagLine(ctx, 'TEK') + ' (optional)',
          'Host › ATM Terminal Builder › Key Readiness: must show READY (parity OK, KCVs stored, keys separated).',
          'Host › Cards: at least one ACTIVE card with a PIN, so the ATM wallet has a card to test with.',
          'Host environment: ATM_TEST_KEY_RELEASE=true (default is ON whenever APP_ENV is not "production").'
        ],
        note: 'The most common cause of "keys do not work" is a tag that points to a key id that does not exist - the Host would then fall back to a built-in lab constant. The Host checklist below flags that as FAIL.'
      }
    ];
    if (hostNow) sections.push(hostNow);
    sections.push(
      {
        title: '2. ATM end - fast path (about 20 seconds)',
        steps: [
          'Open Supervisor (sign in) › tab "2. Commissioning" and choose 🧪 TEST.',
          `Confirm Host URL (${ctx.hostUrl || '<host url>'}) and ATM ID (${id}), then press "⚡ One-click TEST setup".`,
          'It runs: Connect & read Host profile → Load Host-tagged keys → Host verifies the KCVs → Sync cassettes & wallet cards → Go In-Service.',
          'Or do it manually, step by step: 1 Connect · 2 Load keys · 3 Host verification · 4 Sync wallet/cassettes · 5 Go In-Service.'
        ]
      },
      {
        title: '3. What you should see',
        steps: [
          'TMK, TPK and TAK chips green with the same KCVs the Host shows.',
          'Host verification table: every row MATCH. Host state becomes COMMISSIONED (mode TEST).',
          'Insert a wallet card, enter the PIN, do a balance inquiry: approved (RC 00). A PIN error (RC 55) means the TPK differs from the Host key - repeat step 2.'
        ]
      },
      {
        title: '4. Troubleshooting',
        steps: [
          '403 "TEST mode is disabled": set ATM_TEST_KEY_RELEASE=true on the Host (lab only) or use PRODUCTION.',
          '409 "did not release a clear value": the Host key is HSM-only. Import the key with a stored clear value, or use PRODUCTION mode.',
          '409 "not found in Host Key Management": the tag points to a missing key. Create it, or re-tag a real key in ATM Terminal Builder.',
          '"KCV mismatch" on the ATM: the Host changed a key after you loaded it. Press Load keys again.'
        ]
      }
    );
    return {
      mode,
      title: `TEST commissioning manual - ${id}`,
      subtitle: 'Lab shortcut: load the keys tagged on the Host, no key ceremony',
      live,
      sections
    };
  }

  const sections: ManualSection[] = [
    {
      title: '0. How ATM keys really work in production (read this first)',
      steps: [
        'Key hierarchy: the HSM protects everything under its LMK. For each terminal there is a TMK (Terminal Master Key) that is loaded ONCE by hand, and working keys that are sent by the Host under that TMK: TPK/AWK (PIN key), TAK (MAC key) and optionally TEK (track-2 encryption).',
        'The TMK never travels. It is generated inside the HSM, split into 2 or 3 random components, and each component is printed in a tamper-evident mailer for a different custodian. Nobody ever sees the whole key (split knowledge); two or three people must be present to load it (dual control).',
        'At the ATM the custodians type their components into the EPP (encrypting PIN pad). The EPP XORs them, shows the key check value (KCV) and the custodians compare it with the KCV printed on the mailer. Only then is the TMK accepted.',
        'The Host then sends the TPK and TAK encrypted under the TMK (NDC "Extended Encryption Key Change", message class 3). The EPP decrypts them, recomputes each KCV and rejects the message if a KCV differs. The ATM answers with a status message; the Host marks the key change successful.',
        'Only after the keys are in and verified does the ATM go In-Service. Test transactions follow.',
        'Afterwards TPK/TAK are rotated by the Host with a new key change - the TMK ceremony is NOT repeated. The TMK is replaced only by a new ceremony (policy interval, terminal relocation, tamper alarm or suspected compromise).',
        'Never: type or store clear working keys, push the ATM TMK to the Host, reuse one key for several roles, leave factory/default keys in place, or keep components on screen/paper after loading.'
      ]
    },
    {
      title: `1. HOST end - do this BEFORE the engineers go to ${id}`,
      steps: [
        'Host › Key Ceremony Pro: generate a new TMK as 2 or 3 components. Print the mailers: each custodian gets one component and its KCV; also record the FINAL TMK KCV. Keep mailers in separate sealed envelopes.',
        'Host › HSM Keys Management: create a TPK/AWK (PIN key) and a TAK (MAC key) inside the HSM (random, unique to this ATM, ACTIVE). They are never printed.',
        `Host › ATM Terminal Builder: define the terminal (ATM ID ${id}, LUNO ${luno}, bank / institution, acquirer ID) and TAG the three keys:`,
        '   • ' + tagLine(ctx, 'TMK'),
        '   • ' + tagLine(ctx, 'TPK'),
        '   • ' + tagLine(ctx, 'TAK'),
        '   • ' + tagLine(ctx, 'TEK') + ' (optional)',
        'Host › ATM Terminal Builder › Key Readiness: must show READY. The three keys must have DIFFERENT KCVs.',
        'The Host does NOT need to be told the TMK later: the ATM proves it knows the TMK by sending only its KCV.'
      ],
      note: 'What the Host must tag: exactly one TMK, one TPK/AWK and one TAK per ATM (TEK optional), all ACTIVE, with stored KCVs, plus the terminal definition (ATM ID, LUNO, institution, acquirer). Nothing else is needed for key loading.'
    }
  ];
  if (hostNow) sections.push(hostNow);
  sections.push(
    {
      title: '2. ATM end - TMK ceremony (dual / triple control)',
      steps: [
        'Open Supervisor (sign in) › tab "2. Commissioning" and choose 🏦 PRODUCTION.',
        'Step 1 - Connect: reads the non-secret Host profile (tag health + checklist). Fix any FAIL item on the Host before continuing.',
        'Step 2 - Zeroize EPP keys: erases TMK/TPK/TAK on the terminal and marks the Host terminal NOT_COMMISSIONED. Do this on a new, relocated or suspect terminal.',
        'Step 3 - Custodians: choose 2 or 3 custodians. Each one, alone, types the name, their 32-hex component (the field is masked) and the 6-hex component KCV printed on their mailer, then presses "Accept component". The ATM rejects a component whose computed KCV differs from the mailer.',
        'Step 4 - Combine & load TMK: type the FINAL TMK KCV from the mailer. The ATM XORs the accepted components (odd parity applied), compares the KCV, loads the TMK and wipes the components from the screen.',
        'Step 5 - Host confirms TMK: the ATM sends only the TMK KCV; the Host answers match / mismatch. On mismatch STOP - wrong component, wrong mailer, or the wrong TMK is tagged to this ATM.'
      ]
    },
    {
      title: '3. Working keys, acceptance, go-live',
      steps: [
        'Step 6 - Download working keys: the Host sends TPK and TAK (and TEK if tagged) encrypted under the TMK and only after the TMK KCV proof. The EPP decrypts them and checks each KCV against the Host-supplied KCV.',
        'Step 7 - Host acceptance: the ATM reports the KCV of TMK/TPK/TAK; the Host compares each with its tagged key. All rows must show MATCH; the Host records COMMISSIONED (mode PRODUCTION).',
        'Step 8 - Go In-Service. Then run the acceptance transactions: balance inquiry, a small withdrawal, a PIN change, one forced reversal (cash jam fault) and a transaction with a wrong PIN. Check the EJ journal and the Host transaction log.',
        'Keep an audit record: ATM ID, date, custodian names, TMK KCV, TPK/TAK KCVs, Host verification result.'
      ]
    },
    {
      title: '4. Rotation and exceptions',
      steps: [
        'Routine TPK/TAK rotation: Host › ATM Terminal Builder › rotate working keys, then on the ATM run only steps 6-7. No custodians needed.',
        'TMK replacement: tag the new TMK on the Host, then repeat steps 2-8 with new mailers.',
        'Tamper alarm, relocation, hardware swap or suspected compromise: Zeroize EPP, change the TMK, then recommission.'
      ]
    },
    {
      title: '5. Troubleshooting',
      steps: [
        'Component rejected ("KCV differs from mailer"): a character was mistyped, or the custodian used the wrong mailer. Re-enter that component only.',
        'Final KCV mismatch at step 4: wrong component, wrong order of custodians does not matter (XOR), so a different mailer set is the usual cause.',
        'Step 5 mismatch: the ATM TMK is right for the mailers but the Host tags a different TMK, or the mailer belongs to another ATM. Fix the tag on the Host.',
        'Step 6 "refused: TMK KCV": complete step 5 first. "could not wrap TPK/TAK": run Key Readiness on the Host (HSM offline or the key token is invalid).',
        'KCV mismatch inside the key-change message: the TMK on the EPP is not the TMK the Host used. Repeat the ceremony.',
        'RC 55 on a PIN transaction after go-live: the TPK on the ATM differs from the Host key. Repeat step 6-7.',
        'MAC error from the Host: the TAK differs. Repeat step 6-7.'
      ]
    }
  );
  return {
    mode,
    title: `PRODUCTION commissioning manual - ${id}`,
    subtitle: 'Full key ceremony: components + KCV, TMK proof, working keys under TMK, Host acceptance',
    live,
    sections
  };
}

export function manualToMarkdown(m: Manual): string {
  const out: string[] = [`# ${m.title}`, '', `_${m.subtitle}_`, ''];
  if (!m.live) {
    out.push('> Host profile not read - values shown as placeholders. Press "Connect" in the Commissioning tab first for live key ids.', '');
  }
  for (const s of m.sections) {
    out.push(`## ${s.title}`, '');
    s.steps.forEach((st) => {
      out.push(st.startsWith('   ') ? `   ${st.trim()}` : `- ${st}`);
    });
    if (s.note) out.push('', `> ${s.note}`);
    out.push('');
  }
  return out.join('\n');
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function manualToHtml(m: Manual): string {
  const body = m.sections
    .map((s) => {
      const lis = s.steps.map((st) => `<li${st.startsWith('   ') ? ' class="sub"' : ''}>${esc(st.trim())}</li>`).join('');
      return `<h2>${esc(s.title)}</h2><ul>${lis}</ul>${s.note ? `<p class="note">${esc(s.note)}</p>` : ''}`;
    })
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(m.title)}</title><style>
body{font:14px/1.5 Segoe UI,Arial,sans-serif;max-width:860px;margin:24px auto;padding:0 18px;color:#111}
h1{font-size:22px;margin:0}h2{font-size:15px;margin:20px 0 6px;border-bottom:1px solid #bbb;padding-bottom:3px}
.sub{list-style:none;margin-left:14px;font-family:Consolas,monospace;font-size:12.5px}li{margin:3px 0}
.note{background:#fff6dd;border-left:4px solid #e0a800;padding:6px 10px;font-size:13px}.meta{color:#555;margin:2px 0 10px}
</style></head><body><h1>${esc(m.title)}</h1><div class="meta">${esc(m.subtitle)}</div>${body}</body></html>`;
}
