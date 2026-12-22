import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound, Loader2, Pause, Play, Plus, Trash2 } from 'lucide-react';
import { Modal } from './Modal';
import { useToast } from './Toast';
import { accountsApi, type UserAccount } from '../services/accounts';
import { FEATURE_IDS } from '../utils/features';
import type { Business } from '../services/api';

const PASSWORD_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

/** 14 random characters without look-alikes (0/O, 1/l/I), easy to read out to a customer. */
function generatePassword(): string {
  const bytes = crypto.getRandomValues(new Uint32Array(14));
  return Array.from(bytes, b => PASSWORD_CHARS[b % PASSWORD_CHARS.length]).join('');
}

interface Props {
  business: Business | null;
  onClose: () => void;
}

const emptyForm = () => ({
  loginId: '',
  name: '',
  password: generatePassword(),
  role: 'operator' as 'operator' | 'viewer',
  features: [...FEATURE_IDS] as string[],
});

/** Super admin: the login IDs and passwords a customer business uses to open the dashboard. */
export function WorkspaceLogins({ business, onClose }: Props) {
  const { t } = useTranslation();
  const toast = useToast();
  const [accounts, setAccounts] = useState<UserAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  // Shown once after create or reset, so the admin can pass it on; never stored.
  const [handout, setHandout] = useState<{ loginId: string; password: string } | null>(null);

  const load = useCallback(async () => {
    if (!business) return;
    setLoading(true);
    try {
      setAccounts(await accountsApi.list(business.id));
    } catch (err) {
      toast.error('Failed to load logins', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [business, toast]);

  useEffect(() => {
    setForm(emptyForm());
    setHandout(null);
    void load();
  }, [load]);

  const run = async (action: () => Promise<unknown>, done: string) => {
    try {
      await action();
      toast.success(done);
      await load();
    } catch (err) {
      toast.error('Action failed', err instanceof Error ? err.message : undefined);
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!business) return;
    setSaving(true);
    try {
      const created = await accountsApi.create({
        loginId: form.loginId.trim().toLowerCase(),
        name: form.name.trim(),
        password: form.password,
        businessId: business.id,
        role: form.role,
        allowedFeatures: form.features,
      });
      setHandout({ loginId: created.loginId, password: form.password });
      setForm(emptyForm());
      await load();
    } catch (err) {
      toast.error('Failed to create login', err instanceof Error ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  };

  const resetPassword = (a: UserAccount) => {
    if (!window.confirm(`Set a new password for ${a.loginId}? They will be logged out everywhere.`)) return;
    const password = generatePassword();
    void run(async () => {
      await accountsApi.setPassword(a.id, password);
      setHandout({ loginId: a.loginId, password });
    }, 'New password set');
  };

  const toggleFeature = (f: string) =>
    setForm(prev => ({
      ...prev,
      features: prev.features.includes(f) ? prev.features.filter(x => x !== f) : [...prev.features, f],
    }));

  return (
    <Modal
      open={Boolean(business)}
      title={`Logins: ${business?.name ?? ''}`}
      onClose={onClose}
      className="logins-modal"
    >
      <div className="members-modal-content">
        {handout && (
          <div className="logins-handout" role="status">
            <strong>Give these to the customer now. The password is not shown again.</strong>
            <div>
              Login ID: <code>{handout.loginId}</code>
            </div>
            <div>
              Password: <code>{handout.password}</code>
            </div>
            <button
              type="button"
              className="btn-action"
              onClick={() =>
                void navigator.clipboard
                  ?.writeText(`Login ID: ${handout.loginId}\nPassword: ${handout.password}`)
                  .then(() => toast.success('Copied'))
              }
            >
              Copy
            </button>
          </div>
        )}

        <form onSubmit={create} className="logins-form">
          <div className="form-group">
            <label htmlFor="login-id">Login ID</label>
            <input
              id="login-id"
              value={form.loginId}
              onChange={e => setForm({ ...form, loginId: e.target.value })}
              placeholder="ramesh.patel"
              pattern="[a-zA-Z0-9][a-zA-Z0-9._@\-]{2,63}"
              title="3–64 characters: letters, digits, dot, underscore, @ or dash"
              autoComplete="off"
              required
            />
          </div>
          <div className="form-group">
            <label htmlFor="login-name">Name</label>
            <input
              id="login-name"
              value={form.name}
              onChange={e => setForm({ ...form, name: e.target.value })}
              maxLength={100}
              required
            />
          </div>
          <div className="form-group">
            <label htmlFor="login-password">Password</label>
            <div className="logins-password">
              <input
                id="login-password"
                value={form.password}
                onChange={e => setForm({ ...form, password: e.target.value })}
                minLength={10}
                maxLength={128}
                autoComplete="new-password"
                required
              />
              <button
                type="button"
                className="btn-action"
                onClick={() => setForm({ ...form, password: generatePassword() })}
              >
                New
              </button>
            </div>
          </div>
          <div className="form-group">
            <label htmlFor="login-role">Role</label>
            <select
              id="login-role"
              value={form.role}
              onChange={e => setForm({ ...form, role: e.target.value as 'operator' | 'viewer' })}
            >
              <option value="operator">Operator (can work)</option>
              <option value="viewer">Viewer (read only)</option>
            </select>
          </div>
          <fieldset className="logins-features">
            <legend>Features this login can use</legend>
            {FEATURE_IDS.map(f => (
              <label key={f}>
                <input type="checkbox" checked={form.features.includes(f)} onChange={() => toggleFeature(f)} />
                {t(`apiKeys.featureNames.${f}`)}
              </label>
            ))}
          </fieldset>
          <button type="submit" className="primary-button" disabled={saving}>
            {saving ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
            <span>Create login</span>
          </button>
        </form>

        <div className="members-list-container">
          <h4>Logins ({accounts.length})</h4>
          {loading ? (
            <div className="members-loading">
              <Loader2 size={24} className="animate-spin" />
            </div>
          ) : accounts.length === 0 ? (
            <div className="members-empty">
              <p>No logins for this workspace yet.</p>
            </div>
          ) : (
            <div className="members-table-wrap">
              <table className="members-table">
                <thead>
                  <tr>
                    <th>Login ID</th>
                    <th>Name</th>
                    <th>Role</th>
                    <th>Last login</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {accounts.map(a => {
                    const locked = a.lockedUntil && new Date(a.lockedUntil) > new Date();
                    return (
                      <tr key={a.id}>
                        <td>
                          <code>{a.loginId}</code>
                          {!a.isActive && <span className="text-muted"> (disabled)</span>}
                          {locked && <span className="text-muted"> (locked)</span>}
                        </td>
                        <td>{a.name}</td>
                        <td>{a.role}</td>
                        <td>{a.lastLoginAt ? new Date(a.lastLoginAt).toLocaleString() : 'Never'}</td>
                        <td className="logins-actions">
                          <button
                            type="button"
                            className="btn-action"
                            onClick={() => resetPassword(a)}
                            title="Set a new password"
                            aria-label={`Set a new password for ${a.loginId}`}
                          >
                            <KeyRound size={15} />
                          </button>
                          <button
                            type="button"
                            className="btn-action"
                            onClick={() =>
                              void run(
                                () => accountsApi.update(a.id, { isActive: !a.isActive }),
                                a.isActive ? 'Login disabled' : 'Login enabled',
                              )
                            }
                            title={a.isActive ? 'Disable' : 'Enable'}
                            aria-label={`${a.isActive ? 'Disable' : 'Enable'} ${a.loginId}`}
                          >
                            {a.isActive ? <Pause size={15} /> : <Play size={15} />}
                          </button>
                          <button
                            type="button"
                            className="btn-action btn-danger"
                            onClick={() => {
                              if (window.confirm(`Delete the login ${a.loginId}? This cannot be undone.`)) {
                                void run(() => accountsApi.remove(a.id), 'Login deleted');
                              }
                            }}
                            title="Delete"
                            aria-label={`Delete ${a.loginId}`}
                          >
                            <Trash2 size={15} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
