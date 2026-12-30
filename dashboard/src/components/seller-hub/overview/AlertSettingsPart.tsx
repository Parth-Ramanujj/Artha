import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoadError } from '../../LoadError';
import { useToast } from '../texts/useToast';
import { useMt } from '../../../i18n/marketing';
import { keysOf } from '../labels';
import { serverText } from '../texts/serverText';
import { AlertSettingsForm } from './AlertSettingsForm';
import { ALERT_SETTINGS, overviewApi } from './api';
import { CHANNEL_LABEL } from './labels';
import type { AlertChannel, SaveAlertSettings } from './types';

const REMOVE: Record<AlertChannel, SaveAlertSettings> = {
  telegram: { telegramToken: null, telegramChatId: null },
  webhook: { webhookUrl: null, webhookSecret: null },
  email: { alertEmail: null },
};

/** Where the alerts go besides this page: to Telegram, a webhook and email. */
export function AlertSettingsPart() {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const settings = useQuery({ queryKey: ALERT_SETTINGS, queryFn: overviewApi.settings });
  const test = useMutation({
    mutationFn: overviewApi.testSettings,
    onError: e => toast.error(mt('Could not send the test'), e.message),
  });
  const remove = useMutation({
    mutationFn: (channel: AlertChannel) => overviewApi.saveSettings(REMOVE[channel]),
    onSuccess: saved => {
      qc.setQueryData(ALERT_SETTINGS, saved);
      test.reset(); // its answers are about ways that may be gone
    },
    onError: e => toast.error(mt('Could not save'), e.message),
  });
  const s = settings.data;
  const isOn: Record<AlertChannel, boolean> = {
    telegram: !!s?.hasTelegramToken && !!s.telegramChatId,
    webhook: !!s?.webhookHost,
    email: !!s?.alertEmail,
  };
  const channels = keysOf(CHANNEL_LABEL);

  return (
    <section className="sh-group" aria-labelledby="sh-overview-send">
      <h2 id="sh-overview-send">{mt('Get the alerts on your phone')}</h2>
      {settings.error && !s && (
        <LoadError
          message={mt('Could not load the settings: {{reason}}', { reason: serverText(mt, settings.error.message) })}
          onRetry={() => void settings.refetch()}
        />
      )}
      {!s && !settings.error && <p role="status">{mt('Loading…')}</p>}
      {s && (
        <>
          <ul className="sh-overview-list">
            {channels.map(c => (
              <li key={c}>
                <p className="sh-row">
                  {mt(CHANNEL_LABEL[c])}{' '}
                  <span className={`sh-chip${isOn[c] ? ' is-ready' : ''}`}>
                    {isOn[c] ? mt('On') : mt('Not set up')}
                  </span>
                  {c === 'email' && isOn.email && <span className="sh-muted">{s.alertEmail}</span>}
                </p>
                {isOn[c] && (
                  <button
                    type="button"
                    className="btn btn-secondary sh-small"
                    aria-label={`${mt('Remove')}: ${mt(CHANNEL_LABEL[c])}`}
                    disabled={remove.isPending}
                    onClick={() => {
                      const question = mt('Send no more alerts to {{name}}? What is saved for it is deleted.', {
                        name: mt(CHANNEL_LABEL[c]),
                      });
                      if (!window.confirm(question)) return;
                      remove.mutate(c);
                      document.getElementById('sh-overview-set')?.focus(); // this button goes
                    }}
                  >
                    {mt('Remove')}
                  </button>
                )}
              </li>
            ))}
          </ul>
          <div className="sh-row sh-overview-buttons">
            <button
              type="button"
              id="sh-overview-set"
              className="btn btn-secondary sh-small"
              onClick={() => setEditing(true)}
            >
              {channels.some(c => isOn[c]) ? mt('Change') : mt('Set up')}
            </button>
            {channels.some(c => isOn[c]) && (
              <button
                type="button"
                className="btn btn-secondary sh-small"
                aria-disabled={test.isPending}
                onClick={() => {
                  if (!test.isPending) test.mutate();
                }}
              >
                {test.isPending ? mt('Sending…') : mt('Send a test')}
              </button>
            )}
          </div>
          <ul role="status" className="sh-overview-results">
            {test.data?.results.map(({ channel, error }) => (
              <li key={channel}>
                {mt(CHANNEL_LABEL[channel])}:{' '}
                {error ? (
                  <>
                    <span className="sh-chip is-error">{mt('Failed')}</span> {serverText(mt, error)}
                  </>
                ) : (
                  <span className="sh-chip is-ready">{mt('The test was sent')}</span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {editing && s && (
        <AlertSettingsForm
          settings={s}
          onClose={() => setEditing(false)}
          onSaved={saved => {
            qc.setQueryData(ALERT_SETTINGS, saved);
            test.reset();
            setEditing(false);
          }}
        />
      )}
    </section>
  );
}
