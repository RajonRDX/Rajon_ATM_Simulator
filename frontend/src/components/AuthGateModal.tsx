import { useEffect, useRef, useState } from 'react';
import { authStore, useAuth } from '../atm/auth';

interface AuthGateModalProps {
  open: boolean;
  reason: string;
  onCancel: () => void;
  onSuccess: () => void;
}

export function AuthGateModal({ open, reason, onCancel, onSuccess }: AuthGateModalProps) {
  const auth = useAuth();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [err, setErr] = useState('');
  const pwRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setErr('');
      setPassword('');
      window.setTimeout(() => pwRef.current?.focus(), 60);
    }
  }, [open]);

  if (!open) return null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const res = authStore.login(username, password);
    if (!res.ok) {
      setErr(res.message);
      return;
    }
    setPassword('');
    setErr('');
    onSuccess();
  };

  // [atm_rebrand_hide_creds] Credential hint removed from login modal
  return (
    <div className="auth-backdrop" onClick={onCancel}>
      <div className="auth-modal" onClick={(e) => e.stopPropagation()}>
        <div className="auth-head">
          <div className="auth-badge-icon">🔐</div>
          <div style={{ flex: 1 }}>
            <div className="auth-title">Supervisor &amp; Host Sync Authentication</div>
            <div className="auth-sub">{reason || 'Operator credentials required to access terminal controls'}</div>
          </div>
          <button type="button" className="btn sm ghost" onClick={onCancel}>
            ✕
          </button>
        </div>

        <form onSubmit={submit} className="auth-form">
          <label>
            Operator Username
            <input
              value={username}
              autoComplete="username"
              placeholder="e.g. admin"
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>

          <label>
            Password
            <div className="auth-pw-row">
              <input
                ref={pwRef}
                type={showPw ? 'text' : 'password'}
                value={password}
                autoComplete="current-password"
                placeholder="Enter operator password"
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => setShowPw(!showPw)}
                title={showPw ? 'Hide password' : 'Show password'}
              >
                {showPw ? 'Hide' : 'Show'}
              </button>
            </div>
          </label>

          {err && <div className="auth-err">{err}</div>}

          <div className="auth-actions">
            <button type="button" className="btn ghost" onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="btn auth-submit">
              Unlock Console
            </button>
          </div>
        </form>

        <div className="auth-foot">
          <span>
            {auth.users.length} registered operator{auth.users.length === 1 ? '' : 's'} · RBAC &amp; EJ Audit Active
          </span>
        </div>
      </div>
    </div>
  );
}
