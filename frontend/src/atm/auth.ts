import { useSyncExternalStore } from 'react';
import CryptoJS from 'crypto-js';
import { nowStamp } from './util';

export type RoleId = 'SUPER_ADMIN' | 'HOST_ENGINEER' | 'KEY_CUSTODIAN' | 'CIT_REPLENISHER' | 'AUDITOR';

export type PermKey =
  | 'HOST'
  | 'KEYS'
  | 'CASSETTES'
  | 'FAULTS'
  | 'JOURNAL'
  | 'CASHLOG'
  | 'TRACE'
  | 'EMV'
  | 'USERS'
  | 'MODE_TOGGLE'
  | 'KEY_REVEAL';

export const ALL_PERMS: { key: PermKey; label: string; group: 'CONSOLE' | 'ACTION' }[] = [
  { key: 'HOST', label: 'Host Sync & Cloud Keep-Alive', group: 'CONSOLE' },
  { key: 'KEYS', label: 'TMK / Working Key Ceremony', group: 'CONSOLE' },
  { key: 'CASSETTES', label: 'Cassettes & Cash Replenish', group: 'CONSOLE' },
  { key: 'FAULTS', label: 'Service Mode & Fault Injection', group: 'CONSOLE' },
  { key: 'JOURNAL', label: 'Electronic Journal (EJ)', group: 'CONSOLE' },
  { key: 'CASHLOG', label: 'Cash Audit Log', group: 'CONSOLE' },
  { key: 'TRACE', label: 'NDC Packet Inspector', group: 'CONSOLE' },
  { key: 'EMV', label: 'EMV 4.4 Chip / DE 55', group: 'CONSOLE' },
  { key: 'USERS', label: 'User & Access Management', group: 'CONSOLE' },
  { key: 'MODE_TOGGLE', label: 'Toggle IN_SERVICE / SUPERVISOR', group: 'ACTION' },
  { key: 'KEY_REVEAL', label: 'Reveal Clear / Lab Crypto Keys', group: 'ACTION' }
];

export const ROLE_PRESETS: Record<RoleId, { label: string; color: string; perms: PermKey[]; desc: string }> = {
  SUPER_ADMIN: {
    label: 'Super Admin',
    color: '#10b981',
    desc: 'Full terminal control, key ceremony, host sync, and RBAC user management',
    perms: ['HOST', 'KEYS', 'CASSETTES', 'FAULTS', 'JOURNAL', 'CASHLOG', 'TRACE', 'EMV', 'USERS', 'MODE_TOGGLE', 'KEY_REVEAL']
  },
  HOST_ENGINEER: {
    label: 'Host Engineer',
    color: '#38bdf8',
    desc: 'Host/Render link sync, NDC trace, EMV DE 55 inspector, and EJ diagnostics',
    perms: ['HOST', 'JOURNAL', 'TRACE', 'EMV', 'MODE_TOGGLE']
  },
  KEY_CUSTODIAN: {
    label: 'Key Custodian',
    color: '#f59e0b',
    desc: 'PCI-PTS separation of duties: TMK 2/3 component ceremony and working keys only',
    perms: ['KEYS', 'JOURNAL', 'MODE_TOGGLE', 'KEY_REVEAL']
  },
  CIT_REPLENISHER: {
    label: 'CIT Cash Officer',
    color: '#a855f7',
    desc: 'Cassette replenishment, reject/deposit bin clearing, cash audit log, and service mode',
    perms: ['CASSETTES', 'CASHLOG', 'JOURNAL', 'MODE_TOGGLE']
  },
  AUDITOR: {
    label: 'Security Auditor',
    color: '#94a3b8',
    desc: 'Read-only access to EJ journal, cash audit log, NDC trace, and EMV chip inspector',
    perms: ['JOURNAL', 'CASHLOG', 'TRACE', 'EMV']
  }
};

export interface OperatorUser {
  id: string;
  username: string;
  displayName: string;
  role: RoleId;
  perms: PermKey[];
  salt: string;
  passwordHash: string;
  enabled: boolean;
  failedAttempts: number;
  lockedUntil: number;
  isDefaultPassword: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AuthAuditEvent {
  id: number;
  ts: string;
  actor: string;
  action: string;
  detail: string;
  ok: boolean;
}

export interface AuthSession {
  userId: string;
  username: string;
  displayName: string;
  role: RoleId;
  perms: PermKey[];
  loginAt: number;
  lastActivityAt: number;
}

export interface AuthState {
  users: OperatorUser[];
  session: AuthSession | null;
  autoLockMinutes: number;
  audit: AuthAuditEvent[];
}

const STORE_KEY = 'qcash-atm-rbac.v1';
const MAX_FAILS = 5;
const LOCK_MS = 2 * 60 * 1000;

function makeSalt(): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hashPassword(password: string, salt: string): string {
  return CryptoJS.SHA256(`qcash-atm::${salt}::${password}`).toString(CryptoJS.enc.Hex);
}

function seedDefaultAdmin(): OperatorUser {
  const salt = 'f4c91b2e8a7d03561a9e4b2c';
  return {
    id: 'usr-root-admin',
    username: 'admin',
    displayName: 'Terminal Super Admin',
    role: 'SUPER_ADMIN',
    perms: [...ROLE_PRESETS.SUPER_ADMIN.perms],
    salt,
    passwordHash: hashPassword('Admin@1234', salt),
    enabled: true,
    failedAttempts: 0,
    lockedUntil: 0,
    isDefaultPassword: true,
    createdAt: nowStamp(),
    lastLoginAt: null
  };
}

class AuthStore {
  private state: AuthState;
  private listeners = new Set<() => void>();
  private nextAuditId = 1;
  private ejHook: ((level: 'INFO' | 'WARN' | 'ERR', text: string) => void) | null = null;

  constructor() {
    this.state = this.load();
    this.nextAuditId = Math.max(1, ...this.state.audit.map((a) => a.id + 1));
    if (typeof window !== 'undefined') {
      window.setInterval(() => this.checkIdleTimeout(), 15000);
    }
  }

  attachEjLogger(fn: (level: 'INFO' | 'WARN' | 'ERR', text: string) => void) {
    this.ejHook = fn;
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };

  getState = () => this.state;

  private load(): AuthState {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AuthState>;
        if (Array.isArray(parsed.users) && parsed.users.length > 0) {
          return {
            users: parsed.users,
            session: null, // always require fresh authentication on full page reload
            autoLockMinutes: typeof parsed.autoLockMinutes === 'number' ? parsed.autoLockMinutes : 15,
            audit: Array.isArray(parsed.audit) ? parsed.audit.slice(0, 120) : []
          };
        }
      }
    } catch {
      /* ignore storage errors */
    }
    return {
      users: [seedDefaultAdmin()],
      session: null,
      autoLockMinutes: 15,
      audit: []
    };
  }

  private persist() {
    try {
      const payload = {
        users: this.state.users,
        autoLockMinutes: this.state.autoLockMinutes,
        audit: this.state.audit.slice(0, 120)
      };
      localStorage.setItem(STORE_KEY, JSON.stringify(payload));
    } catch {
      /* ignore */
    }
  }

  private emit(patch: Partial<AuthState>) {
    this.state = { ...this.state, ...patch };
    this.persist();
    this.listeners.forEach((l) => l());
  }

  private record(actor: string, action: string, detail: string, ok: boolean) {
    const ev: AuthAuditEvent = {
      id: this.nextAuditId++,
      ts: nowStamp(),
      actor,
      action,
      detail,
      ok
    };
    this.state = { ...this.state, audit: [ev, ...this.state.audit].slice(0, 120) };
    this.ejHook?.(ok ? 'INFO' : 'WARN', `OPERATOR AUTH [${action}] ${actor}: ${detail}`);
  }

  private checkIdleTimeout() {
    const { session, autoLockMinutes } = this.state;
    if (!session || autoLockMinutes <= 0) return;
    if (Date.now() - session.lastActivityAt > autoLockMinutes * 60 * 1000) {
      this.record(session.username, 'AUTO_LOCK', `Session locked after ${autoLockMinutes}m inactivity`, true);
      this.emit({ session: null });
    }
  }

  touch() {
    if (!this.state.session) return;
    this.state = {
      ...this.state,
      session: { ...this.state.session, lastActivityAt: Date.now() }
    };
  }

  hasPerm(perm: PermKey): boolean {
    const s = this.state.session;
    if (!s) return false;
    return s.perms.includes(perm);
  }

  isDefaultAdminUnchanged(): boolean {
    const adm = this.state.users.find((u) => u.username === 'admin');
    return Boolean(adm?.isDefaultPassword);
  }

  login(usernameIn: string, password: string): { ok: boolean; message: string; session?: AuthSession } {
    const uname = usernameIn.trim().toLowerCase();
    if (!uname || !password) {
      return { ok: false, message: 'Enter both username and password.' };
    }
    const idx = this.state.users.findIndex((u) => u.username.toLowerCase() === uname);
    if (idx < 0) {
      this.record(uname, 'LOGIN_FAILED', 'Unknown operator username', false);
      this.emit({});
      return { ok: false, message: 'Invalid username or password.' };
    }

    const user = { ...this.state.users[idx] };
    if (!user.enabled) {
      this.record(user.username, 'LOGIN_BLOCKED', 'Account is disabled', false);
      this.emit({});
      return { ok: false, message: 'This operator account is disabled. Contact a Super Admin.' };
    }

    const now = Date.now();
    if (user.lockedUntil > now) {
      const secs = Math.ceil((user.lockedUntil - now) / 1000);
      this.record(user.username, 'LOGIN_LOCKED', `Account temporarily locked (${secs}s left)`, false);
      this.emit({});
      return { ok: false, message: `Account temporarily locked due to failed attempts. Try again in ${secs}s.` };
    }

    const candidateHash = hashPassword(password, user.salt);
    if (candidateHash !== user.passwordHash) {
      user.failedAttempts += 1;
      if (user.failedAttempts >= MAX_FAILS) {
        user.lockedUntil = now + LOCK_MS;
        user.failedAttempts = 0;
        const nextUsers = [...this.state.users];
        nextUsers[idx] = user;
        this.record(user.username, 'ACCOUNT_LOCKED', `Locked for 2 minutes after ${MAX_FAILS} bad passwords`, false);
        this.emit({ users: nextUsers });
        return { ok: false, message: `Too many failed attempts. Account locked for 2 minutes.` };
      }
      const nextUsers = [...this.state.users];
      nextUsers[idx] = user;
      const left = MAX_FAILS - user.failedAttempts;
      this.record(user.username, 'LOGIN_FAILED', `Wrong password (${left} attempts remaining)`, false);
      this.emit({ users: nextUsers });
      return { ok: false, message: `Invalid username or password (${left} attempt${left === 1 ? '' : 's'} remaining).` };
    }

    user.failedAttempts = 0;
    user.lockedUntil = 0;
    user.lastLoginAt = nowStamp();
    const nextUsers = [...this.state.users];
    nextUsers[idx] = user;

    const session: AuthSession = {
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      perms: [...user.perms],
      loginAt: now,
      lastActivityAt: now
    };
    this.record(user.username, 'LOGIN_OK', `Authenticated as ${ROLE_PRESETS[user.role].label}`, true);
    this.emit({ users: nextUsers, session });
    return { ok: true, message: `Welcome, ${user.displayName} (${ROLE_PRESETS[user.role].label}).`, session };
  }

  logout() {
    if (!this.state.session) return;
    this.record(this.state.session.username, 'LOGOUT', 'Console locked by operator', true);
    this.emit({ session: null });
  }

  createUser(input: {
    username: string;
    displayName: string;
    password: string;
    role: RoleId;
    perms: PermKey[];
  }): { ok: boolean; message: string } {
    if (!this.hasPerm('USERS')) return { ok: false, message: 'Access denied: USERS permission required.' };
    const username = input.username.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
    if (username.length < 3) return { ok: false, message: 'Username must be at least 3 characters (letters, digits, . _ -).' };
    if (this.state.users.some((u) => u.username.toLowerCase() === username)) {
      return { ok: false, message: `Username '${username}' already exists.` };
    }
    if (input.password.length < 6) return { ok: false, message: 'Password must be at least 6 characters.' };
    const perms = input.perms.length > 0 ? Array.from(new Set(input.perms)) : [...ROLE_PRESETS[input.role].perms];
    const salt = makeSalt();
    const u: OperatorUser = {
      id: `usr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      username,
      displayName: (input.displayName.trim() || username).slice(0, 32),
      role: input.role,
      perms,
      salt,
      passwordHash: hashPassword(input.password, salt),
      enabled: true,
      failedAttempts: 0,
      lockedUntil: 0,
      isDefaultPassword: false,
      createdAt: nowStamp(),
      lastLoginAt: null
    };
    const actor = this.state.session?.username ?? 'system';
    this.record(actor, 'USER_CREATED', `Created '${u.username}' (${ROLE_PRESETS[u.role].label}, ${perms.length} perms)`, true);
    this.emit({ users: [...this.state.users, u] });
    return { ok: true, message: `Operator '${u.username}' created with ${perms.length} permission(s).` };
  }

  updateUserAccess(userId: string, role: RoleId, perms: PermKey[], displayName?: string): { ok: boolean; message: string } {
    if (!this.hasPerm('USERS')) return { ok: false, message: 'Access denied: USERS permission required.' };
    const target = this.state.users.find((u) => u.id === userId);
    if (!target) return { ok: false, message: 'Operator not found.' };
    const cleanPerms = Array.from(new Set(perms));
    // Ensure at least one active Super Admin keeps USERS permission
    const otherAdmins = this.state.users.filter((u) => u.id !== userId && u.enabled && u.perms.includes('USERS'));
    if (otherAdmins.length === 0 && !cleanPerms.includes('USERS')) {
      return { ok: false, message: 'Cannot remove USERS permission from the last active administrator.' };
    }
    const nextUsers = this.state.users.map((u) =>
      u.id === userId
        ? { ...u, role, perms: cleanPerms, displayName: displayName?.trim() ? displayName.trim().slice(0, 32) : u.displayName }
        : u
    );
    const nextSession =
      this.state.session && this.state.session.userId === userId
        ? { ...this.state.session, role, perms: cleanPerms, displayName: displayName?.trim() || this.state.session.displayName }
        : this.state.session;
    this.record(this.state.session?.username ?? 'system', 'USER_UPDATED', `Updated '${target.username}' -> ${role} (${cleanPerms.length} perms)`, true);
    this.emit({ users: nextUsers, session: nextSession });
    return { ok: true, message: `Updated access for '${target.username}'.` };
  }

  toggleUserEnabled(userId: string): { ok: boolean; message: string } {
    if (!this.hasPerm('USERS')) return { ok: false, message: 'Access denied: USERS permission required.' };
    const target = this.state.users.find((u) => u.id === userId);
    if (!target) return { ok: false, message: 'Operator not found.' };
    if (this.state.session?.userId === userId) return { ok: false, message: 'You cannot disable your own active account.' };
    if (target.enabled) {
      const otherAdmins = this.state.users.filter((u) => u.id !== userId && u.enabled && u.perms.includes('USERS'));
      if (otherAdmins.length === 0 && target.perms.includes('USERS')) {
        return { ok: false, message: 'Cannot disable the last active administrator.' };
      }
    }
    const nextEnabled = !target.enabled;
    const nextUsers = this.state.users.map((u) => (u.id === userId ? { ...u, enabled: nextEnabled, lockedUntil: 0, failedAttempts: 0 } : u));
    this.record(this.state.session?.username ?? 'system', nextEnabled ? 'USER_ENABLED' : 'USER_DISABLED', `Target '${target.username}'`, true);
    this.emit({ users: nextUsers });
    return { ok: true, message: `Operator '${target.username}' ${nextEnabled ? 'enabled' : 'disabled'}.` };
  }

  unlockUser(userId: string): { ok: boolean; message: string } {
    if (!this.hasPerm('USERS')) return { ok: false, message: 'Access denied.' };
    const target = this.state.users.find((u) => u.id === userId);
    if (!target) return { ok: false, message: 'Operator not found.' };
    const nextUsers = this.state.users.map((u) => (u.id === userId ? { ...u, lockedUntil: 0, failedAttempts: 0 } : u));
    this.record(this.state.session?.username ?? 'system', 'USER_UNLOCKED', `Unlocked '${target.username}'`, true);
    this.emit({ users: nextUsers });
    return { ok: true, message: `Unlocked '${target.username}'.` };
  }

  resetUserPassword(userId: string, newPassword: string): { ok: boolean; message: string } {
    if (!this.hasPerm('USERS')) return { ok: false, message: 'Access denied.' };
    if (newPassword.length < 6) return { ok: false, message: 'New password must be at least 6 characters.' };
    const target = this.state.users.find((u) => u.id === userId);
    if (!target) return { ok: false, message: 'Operator not found.' };
    const salt = makeSalt();
    const nextUsers = this.state.users.map((u) =>
      u.id === userId
        ? { ...u, salt, passwordHash: hashPassword(newPassword, salt), isDefaultPassword: false, failedAttempts: 0, lockedUntil: 0 }
        : u
    );
    this.record(this.state.session?.username ?? 'system', 'PASSWORD_RESET', `Password reset for '${target.username}'`, true);
    this.emit({ users: nextUsers });
    return { ok: true, message: `Password updated for '${target.username}'.` };
  }

  changeOwnPassword(currentPassword: string, newPassword: string): { ok: boolean; message: string } {
    const s = this.state.session;
    if (!s) return { ok: false, message: 'Not authenticated.' };
    if (newPassword.length < 6) return { ok: false, message: 'New password must be at least 6 characters.' };
    const target = this.state.users.find((u) => u.id === s.userId);
    if (!target) return { ok: false, message: 'Operator account missing.' };
    if (hashPassword(currentPassword, target.salt) !== target.passwordHash) {
      return { ok: false, message: 'Current password is incorrect.' };
    }
    const salt = makeSalt();
    const nextUsers = this.state.users.map((u) =>
      u.id === s.userId ? { ...u, salt, passwordHash: hashPassword(newPassword, salt), isDefaultPassword: false } : u
    );
    this.record(s.username, 'PASSWORD_CHANGED', 'Operator updated own password', true);
    this.emit({ users: nextUsers });
    return { ok: true, message: 'Your password has been updated.' };
  }

  deleteUser(userId: string): { ok: boolean; message: string } {
    if (!this.hasPerm('USERS')) return { ok: false, message: 'Access denied.' };
    const target = this.state.users.find((u) => u.id === userId);
    if (!target) return { ok: false, message: 'Operator not found.' };
    if (this.state.session?.userId === userId) return { ok: false, message: 'Cannot delete your own active session.' };
    const otherAdmins = this.state.users.filter((u) => u.id !== userId && u.enabled && u.perms.includes('USERS'));
    if (otherAdmins.length === 0 && target.perms.includes('USERS')) {
      return { ok: false, message: 'Cannot delete the last active administrator.' };
    }
    this.record(this.state.session?.username ?? 'system', 'USER_DELETED', `Deleted operator '${target.username}'`, true);
    this.emit({ users: this.state.users.filter((u) => u.id !== userId) });
    return { ok: true, message: `Deleted operator '${target.username}'.` };
  }

  setAutoLockMinutes(mins: number) {
    if (!this.hasPerm('USERS')) return;
    this.record(this.state.session?.username ?? 'system', 'AUTOLOCK_CFG', `Auto-lock set to ${mins === 0 ? 'NEVER' : `${mins}m`}`, true);
    this.emit({ autoLockMinutes: mins });
  }
}

export const authStore = new AuthStore();

export function useAuth(): AuthState {
  return useSyncExternalStore(authStore.subscribe, authStore.getState);
}
