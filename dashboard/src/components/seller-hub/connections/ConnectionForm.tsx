import { useId, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { useUnsavedWarning } from '../../../hooks/useUnsavedWarning';
import { useMt } from '../../../i18n/marketing';
import { useHub } from '../hub';
import { OutLinks } from '../parts';
import { serverText } from '../texts/serverText';
import { connectionsApi } from './api';
import type { Adapter, AdapterField, Connection } from './types';

type Values = Record<string, string>;
const PRACTICE = 'sandbox';

interface Props {
  /** Missing: a new one. */
  connection?: Connection;
  adapters: Adapter[];
  onClose: () => void;
}

/** Add an account at a marketplace, or change it. Saved keys are never filled in: only that they are there. */
export function ConnectionForm({ connection, adapters, onClose }: Props) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const { platforms, platformName } = useHub();
  const [before] = useState(() => ({
    adapterId: connection?.adapter ?? PRACTICE,
    platformId: connection?.platformId ?? '',
    /** null: the name Artha suggests. */
    label: connection?.label ?? null,
    config: connection?.config ?? {},
    secrets: {} as Values,
    buffer: String(connection?.buffer ?? 0),
  }));
  const [form, setForm] = useState(before);
  const set = (patch: Partial<typeof form>) => setForm(f => ({ ...f, ...patch }));
  const adapter = adapters.find(a => a.id === form.adapterId);

  const choices = platforms.filter(p => !adapter?.platformIds || adapter.platformIds.includes(p.id));
  const platformId = connection || choices.length !== 1 ? form.platformId : choices[0].id;
  const name = platformId && platformName(platformId);
  const suggested = name && adapter?.id === PRACTICE ? mt('Practice: {{name}}', { name }) : name;
  const label = form.label ?? suggested;

  const dirty = JSON.stringify(form) !== JSON.stringify(before);
  useUnsavedWarning(dirty);
  const close = () => {
    if (!dirty || window.confirm(mt('Close without saving? Your changes will be lost.'))) onClose();
  };

  const save = useMutation({
    mutationFn: () => {
      const only = (values: Values, keep: (key: string) => boolean) =>
        Object.fromEntries(Object.entries(values).filter(([key]) => keep(key)));
      const secrets = only(form.secrets, key => !!form.secrets[key].trim());
      const buffer = Number(form.buffer);
      if (!connection) {
        const config = only(form.config, key => !!form.config[key].trim());
        return connectionsApi.create({ platformId, adapter: form.adapterId, label, config, secrets, buffer });
      }
      const config = only(form.config, key => form.config[key] !== (before.config[key] ?? ''));
      return connectionsApi.update(connection.id, {
        ...(label !== before.label && { label }),
        ...(form.buffer !== before.buffer && { buffer }),
        ...(Object.keys(config).length && { config }),
        ...(Object.keys(secrets).length && { secrets }),
      });
    },
    onSuccess: () => {
      toast.success(mt('Saved'));
      void qc.invalidateQueries({ queryKey: ['seller-hub'] });
      if (formRef.current) onClose(); // without the form: closed meanwhile, another window can be open
    },
  });

  const field = (f: AdapterField, part: 'config' | 'secrets') => {
    const saved = part === 'secrets' && !!connection?.secretsSet.includes(f.key);
    const helpId = `${formId}-${f.key}`;
    const fieldName = serverText(mt, f.label);
    const help = [f.help && serverText(mt, f.help), saved && mt('Saved. Leave it empty to keep it.')]
      .filter(Boolean)
      .join(' ');
    const shared = {
      required: !f.optional && !saved,
      'aria-describedby': help ? helpId : undefined,
      value: form[part][f.key] ?? '',
      onChange: (e: { target: { value: string } }) => set({ [part]: { ...form[part], [f.key]: e.target.value } }),
    };
    return (
      <div key={f.key}>
        <label>
          {f.optional ? `${fieldName} (${mt('optional')})` : fieldName}
          {f.options ? (
            <select id={`${helpId}-field`} {...shared}>
              <option value="">{f.optional ? mt('No') : mt('Choose…')}</option>
              {f.options.map(o => (
                <option key={o.value} value={o.value}>
                  {serverText(mt, o.label)}
                </option>
              ))}
            </select>
          ) : (
            <input
              id={`${helpId}-field`}
              {...shared}
              className="input"
              type={part === 'secrets' ? 'password' : 'text'}
              autoComplete={part === 'secrets' ? 'new-password' : 'off'} // no login of this site belongs here
              spellCheck={false}
              maxLength={part === 'secrets' ? 4000 : 200}
            />
          )}
        </label>
        {help && (
          <p id={helpId} className="sh-muted">
            {help}
          </p>
        )}
      </div>
    );
  };

  return (
    <Modal
      title={connection ? mt('Edit connection') : mt('Add connection')}
      onClose={close}
      closeLabel={mt('Close')}
      className="sh-modal"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={close}>
            {mt('Cancel')}
          </button>
          <button
            type="submit"
            form={formId}
            className="btn btn-primary"
            disabled={(connection && !dirty) || save.isPending}
          >
            {save.isPending ? mt('Saving and checking…') : connection ? mt('Save') : mt('Save and check')}
          </button>
        </>
      }
    >
      <form
        id={formId}
        ref={formRef}
        className="sh-form"
        onSubmit={e => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {!connection && (
          <fieldset>
            <legend>{mt('What do you want to connect?')}</legend>
            {adapters.map(a => (
              <label key={a.id} className="sh-check">
                <input
                  type="radio"
                  name={`${formId}-adapter`}
                  checked={a.id === form.adapterId}
                  // The fields of another kind have other names.
                  onChange={() => set({ adapterId: a.id, platformId: '', config: {}, secrets: {} })}
                />
                <span>
                  {serverText(mt, a.label)}{' '}
                  {a.id === PRACTICE && <span className="sh-chip is-ready">{mt('Try this first')}</span>}
                  {a.unproven && <span className="sh-chip is-warn">{mt('Not yet tried with a real account')}</span>}
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {adapter && (
          <div className="sh-note sh-connections-how">
            {adapter.unproven && (
              <p>
                {mt(
                  'Built from the documentation, not yet tried with a real account. Compare the first updates in the seller panel.',
                )}
              </p>
            )}
            <p>{serverText(mt, adapter.howToGetAccess)}</p>
            <OutLinks links={[[mt('Documentation of the marketplace'), adapter.docsUrl]]} />
          </div>
        )}
        {adapter?.loginRedirectUri && (
          <div>
            <label>
              {mt('Callback address')}
              <input
                className="input"
                readOnly
                aria-describedby={`${formId}-callback`}
                value={adapter.loginRedirectUri}
                onFocus={e => e.target.select()}
              />
            </label>
            <p id={`${formId}-callback`} className="sh-muted">
              {mt('Copy this to the settings of your app at the marketplace. After saving here, log in there.')}
            </p>
          </div>
        )}
        {connection ? (
          <p>
            {mt('Marketplace')}: <strong>{platformName(connection.platformId)}</strong>
          </p>
        ) : (
          <label>
            {mt('Marketplace')}
            <select required value={platformId} onChange={e => set({ platformId: e.target.value })}>
              <option value="" disabled>
                {mt('Choose…')}
              </option>
              {choices.map(p => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div>
          <label>
            {mt('Name of this connection')}
            <input
              className="input"
              required
              maxLength={80}
              aria-describedby={`${formId}-label`}
              value={label}
              onChange={e => set({ label: e.target.value })}
            />
          </label>
          <p id={`${formId}-label`} className="sh-muted">
            {mt('Only for you, to tell two accounts apart.')}
          </p>
        </div>
        {adapter?.configFields.map(f => field(f, 'config'))}
        {adapter?.secretFields.map(f => field(f, 'secrets'))}
        <div>
          <label>
            {mt('Pieces kept back')}
            <input
              type="number"
              className="input"
              required
              min={0}
              max={100_000}
              step={1}
              aria-describedby={`${formId}-buffer`}
              value={form.buffer}
              onChange={e => set({ buffer: e.target.value })}
            />
          </label>
          <p id={`${formId}-buffer`} className="sh-muted">
            {mt(
              'So that you never sell more than you have. With 2 kept back and 5 in stock, the marketplace is told 3.',
            )}
          </p>
        </div>
        {save.error && (
          <p className="sh-note is-warn" role="alert">
            {mt('Could not save')}: {serverText(mt, save.error.message)}
          </p>
        )}
      </form>
    </Modal>
  );
}
