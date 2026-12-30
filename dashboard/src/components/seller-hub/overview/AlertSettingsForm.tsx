import { useId, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { useUnsavedWarning } from '../../../hooks/useUnsavedWarning';
import { useMt } from '../../../i18n/marketing';
import { changedFields } from '../../../utils/changedFields';
import { serverText } from '../texts/serverText';
import { overviewApi } from './api';
import type { AlertSettings } from './types';

interface Props {
  settings: AlertSettings;
  onClose: () => void;
  onSaved: (saved: AlertSettings) => void;
}

/** Where alerts go. The saved token, webhook address and secret are never shown: an empty field keeps them. */
export function AlertSettingsForm({ settings, onClose, onSaved }: Props) {
  const mt = useMt();
  const toast = useToast();
  const formId = useId();
  const [before] = useState(() => ({
    telegramToken: '',
    telegramChatId: settings.telegramChatId ?? '',
    webhookUrl: '',
    webhookSecret: '' as string | null,
    alertEmail: settings.alertEmail ?? '',
  }));
  const [form, setForm] = useState(before);
  const set = (patch: Partial<typeof form>) => setForm(f => ({ ...f, ...patch }));
  const changes = changedFields(before, form);
  const dirty = Object.keys(changes).length > 0;
  useUnsavedWarning(dirty);
  const close = () => {
    if (!dirty || window.confirm(mt('Close without saving? Your changes will be lost.'))) onClose();
  };
  const save = useMutation({
    mutationFn: () => overviewApi.saveSettings(changes), // an emptied field clears what is saved
    onSuccess: saved => {
      toast.success(mt('Saved'));
      onSaved(saved);
    },
  });
  const locked = !settings.canSaveSecrets;
  const hasToken = settings.hasTelegramToken;

  return (
    <Modal
      title={mt('Get the alerts on your phone')}
      onClose={close}
      closeLabel={mt('Close')}
      className="sh-modal"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={close}>
            {mt('Cancel')}
          </button>
          <button type="submit" form={formId} className="btn btn-primary" disabled={!dirty || save.isPending}>
            {save.isPending ? mt('Saving…') : mt('Save')}
          </button>
        </>
      }
    >
      <form
        id={formId}
        className="sh-form"
        onSubmit={e => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {locked && (
          <p className="sh-note is-warn">
            {mt(
              'This server cannot keep a token or a secret safely yet, so they cannot be saved. Ask its operator to set GOOGLE_TOKEN_ENCRYPTION_KEY.',
            )}
          </p>
        )}
        <fieldset>
          <legend>Telegram</legend>
          <ol className="sh-overview-steps">
            <li>{mt('In Telegram open @BotFather and send /newbot. It gives you a token: put it here.')}</li>
            <li>{mt('Open your new bot and press Start. Before that it may not write to you.')}</li>
            <li>
              {mt(
                'Open @userinfobot and press Start. It answers with your id, a number: that is the chat id. For a channel, make your bot an admin there and enter its @name.',
              )}
            </li>
          </ol>
          <div className="sh-overview-field">
            <label>
              {mt('Bot token')}
              <input
                type="password"
                className="input"
                autoComplete="new-password"
                spellCheck={false}
                disabled={locked}
                required={!hasToken && !!form.telegramChatId}
                aria-describedby={hasToken ? `${formId}-token` : undefined}
                value={form.telegramToken}
                onChange={e => set({ telegramToken: e.target.value })}
              />
            </label>
            {hasToken && (
              <p id={`${formId}-token`} className="sh-muted">
                {mt('Saved. Leave it empty to keep it.')}
              </p>
            )}
          </div>
          <label className="sh-overview-field">
            {mt('Chat id')}
            <input
              className="input"
              autoComplete="off"
              maxLength={41}
              required={hasToken || !!form.telegramToken}
              value={form.telegramChatId}
              onChange={e => set({ telegramChatId: e.target.value })}
            />
          </label>
        </fieldset>
        <fieldset>
          <legend>{mt('Email')}</legend>
          {settings.canEmail ? (
            <label className="sh-overview-field">
              {mt('Email address for alerts')}
              <input
                type="email"
                className="input"
                maxLength={200}
                value={form.alertEmail}
                onChange={e => set({ alertEmail: e.target.value })}
              />
            </label>
          ) : (
            <p>
              {mt(
                'First connect an email account of your business under Integrations. Then you can enter an address here.',
              )}
            </p>
          )}
          <p className="sh-muted">{mt('Email brings only what is urgent or needs a look, not every new order.')}</p>
        </fieldset>
        <fieldset>
          <legend>{mt('Webhook')}</legend>
          <p className="sh-muted">
            {mt(
              'For a programmer or an automation tool: Artha sends each alert as JSON to this address. With a secret, the header X-Signature signs it.',
            )}
          </p>
          <div className="sh-overview-field">
            <label>
              {mt('Webhook address')}
              <input
                type="url"
                className="input"
                autoComplete="off"
                disabled={locked}
                aria-describedby={settings.webhookHost ? `${formId}-webhook` : undefined}
                pattern="https://.+"
                title={mt('A link that starts with https://')}
                placeholder="https://"
                maxLength={500}
                value={form.webhookUrl}
                onChange={e => set({ webhookUrl: e.target.value })}
              />
            </label>
            {settings.webhookHost && (
              <p id={`${formId}-webhook`} className="sh-muted">
                {settings.webhookHost}. {mt('Saved. Leave it empty to keep it.')}
              </p>
            )}
          </div>
          <div className="sh-overview-field">
            <label>
              {mt('Secret')} ({mt('optional')})
              <input
                type="password"
                className="input"
                autoComplete="new-password"
                spellCheck={false}
                maxLength={200}
                disabled={locked || form.webhookSecret === null}
                aria-describedby={settings.hasWebhookSecret ? `${formId}-secret` : undefined}
                value={form.webhookSecret ?? ''}
                onChange={e => set({ webhookSecret: e.target.value })}
              />
            </label>
            {settings.hasWebhookSecret && (
              <>
                <p id={`${formId}-secret`} className="sh-muted">
                  {mt('Saved. Leave it empty to keep it.')}
                </p>
                <label className="sh-check">
                  <input
                    type="checkbox"
                    checked={form.webhookSecret === null}
                    onChange={e => set({ webhookSecret: e.target.checked ? null : '' })}
                  />
                  {mt('Remove the saved secret')}
                </label>
              </>
            )}
          </div>
        </fieldset>
        {save.error && (
          <p className="sh-note is-warn" role="alert">
            {mt('Could not save')}: {serverText(mt, save.error.message)}
          </p>
        )}
      </form>
    </Modal>
  );
}
