import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound } from 'lucide-react';
import { Modal } from './Modal';
import { useToast } from './Toast';
import { accountsApi } from '../services/accounts';

const MIN_LENGTH = 10;

/** Sidebar button + dialog for people who log in with an ID and password (not API keys). */
export function ChangePassword({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation();
  const toast = useToast();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const close = () => {
    setOpen(false);
    setCurrent('');
    setNext('');
    setConfirm('');
    setError('');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next.length < MIN_LENGTH) return setError(t('account.tooShort', { count: MIN_LENGTH }));
    if (next !== confirm) return setError(t('account.mismatch'));
    if (next === current) return setError(t('account.samePassword'));
    setSaving(true);
    setError('');
    try {
      await accountsApi.changeOwnPassword(current, next);
      toast.success(t('account.changed'), t('account.changedHint'));
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('account.failed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <button
        className="logout-btn change-password-btn"
        onClick={() => setOpen(true)}
        title={collapsed ? t('account.changePassword') : undefined}
        aria-label={t('account.changePassword')}
      >
        <KeyRound size={20} />
        {!collapsed && <span>{t('account.changePassword')}</span>}
      </button>
      <Modal
        open={open}
        onClose={close}
        title={t('account.changePassword')}
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={close}>
              {t('common.cancel')}
            </button>
            <button type="submit" form={formId} className="btn-primary" disabled={saving}>
              {saving ? t('account.saving') : t('account.save')}
            </button>
          </>
        }
      >
        <form id={formId} onSubmit={submit} className="change-password-form">
          <label htmlFor={`${formId}-current`}>{t('account.current')}</label>
          <input
            id={`${formId}-current`}
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={e => setCurrent(e.target.value)}
            maxLength={128}
            required
          />
          <label htmlFor={`${formId}-new`}>{t('account.new')}</label>
          <input
            id={`${formId}-new`}
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={e => setNext(e.target.value)}
            maxLength={128}
            required
          />
          <label htmlFor={`${formId}-confirm`}>{t('account.confirm')}</label>
          <input
            id={`${formId}-confirm`}
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={e => setConfirm(e.target.value)}
            maxLength={128}
            required
          />
          <p className="change-password-hint">{t('account.hint', { count: MIN_LENGTH })}</p>
          {error && (
            <p className="change-password-error" role="alert">
              {error}
            </p>
          )}
        </form>
      </Modal>
    </>
  );
}
