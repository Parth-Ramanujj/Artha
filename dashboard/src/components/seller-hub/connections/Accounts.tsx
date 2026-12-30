import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useToast } from '../texts/useToast';
import { useMt } from '../../../i18n/marketing';
import { useFilters, useHub } from '../hub';
import { serverText } from '../texts/serverText';
import { connectionsApi } from './api';
import { ConnectionForm } from './ConnectionForm';
import { CONNECTION_STATUS_LABEL, timeText } from './labels';
import type { Adapter, Connection } from './types';

const STATUS_CLASS = { new: '', ok: ' is-ready', error: ' is-error', off: '' };

/** The seller's accounts at the marketplaces, each with what can be done with it. */
export function Accounts({ connections, adapters }: { connections: Connection[]; adapters: Adapter[] }) {
  const mt = useMt();
  const { platforms } = useHub();
  const add = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState<Connection | 'new' | null>(null);
  // The API refuses a new connection for a marketplace that is hidden.
  const usable = adapters.filter(a => !a.platformIds || platforms.some(p => a.platformIds!.includes(p.id)));

  return (
    <>
      <div className="sh-bar">
        <p className="sh-connections-intro">
          {mt(
            'A connection sends your stock and prices to a marketplace and reads its new orders, all by itself. Try the practice marketplace first: nothing leaves Artha.',
          )}
        </p>
        <button type="button" ref={add} className="btn btn-primary" onClick={() => setEditing('new')}>
          <Plus size={16} aria-hidden="true" /> {mt('Add connection')}
        </button>
      </div>
      {!adapters.some(a => a.platformIds) && (
        <p className="sh-note">
          {mt(
            'Only the practice marketplace is on at the moment. First get API access from the marketplace. Then ask the operator of this server to switch it on (SELLER_HUB_ADAPTERS). Until then, use the files under Listings and Orders.',
          )}
        </p>
      )}
      {connections.length ? (
        <div className="sh-grid">
          {connections.map(c => (
            <Account
              key={c.id}
              connection={c}
              adapter={adapters.find(a => a.id === c.adapter)}
              onEdit={() => setEditing(c)}
              onDelete={() => add.current?.focus()} // this card is about to go, and the focus with it
            />
          ))}
        </div>
      ) : (
        <p className="sh-muted">{mt('No connection yet. Press Add connection and start with the practice one.')}</p>
      )}
      {editing && (
        <ConnectionForm
          connection={editing === 'new' ? undefined : editing}
          adapters={editing === 'new' ? usable : adapters}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

interface AccountProps {
  connection: Connection;
  /** Missing when the server no longer has this kind. */
  adapter?: Adapter;
  onEdit: () => void;
  onDelete: () => void;
}

function Account({ connection: c, adapter, onEdit, onDelete }: AccountProps) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const { platformName } = useHub();
  const { set } = useFilters();
  // Orders that were read take stock, and what went wrong raises alerts.
  const onSettled = () => qc.invalidateQueries({ queryKey: ['seller-hub'] });
  const onError = (e: Error) => toast.error(mt('That did not work'), e.message);

  const check = useMutation({
    /** `isOn`: also switches it on or off. */
    mutationFn: (isOn?: boolean) =>
      isOn === undefined ? connectionsApi.check(c.id) : connectionsApi.update(c.id, { isOn }),
    onSuccess: ({ status, lastError }) => {
      if (status === 'ok') toast.success(mt('It works'), c.label);
      if (status === 'error') toast.error(mt('It does not work'), lastError ? serverText(mt, lastError) : undefined);
    },
    onError,
    onSettled,
  });
  const sync = useMutation({ mutationFn: () => connectionsApi.sync(c.id), onError, onSettled });
  const remove = useMutation({
    mutationFn: () => connectionsApi.remove(c.id),
    onError: e => toast.error(mt('Could not delete'), e.message),
    onSettled,
  });
  const login = useMutation({
    mutationFn: () => connectionsApi.login(c.id),
    onSuccess: ({ url }) => window.open(url, '_self'), // the marketplace sends the browser back to this tab
    onError,
  });
  const busy = [check, sync, remove, login].some(m => m.isPending);

  const button = (text: string, onClick: () => void, primary = false) => (
    <button
      type="button"
      className={`btn ${primary ? 'btn-primary' : 'btn-secondary'} sh-small`}
      aria-label={`${text}: ${c.label}`}
      aria-disabled={busy} // `disabled` would take the keyboard focus away
      onClick={() => {
        if (!busy) onClick();
      }}
    >
      {text}
    </button>
  );
  const isOn = c.status !== 'off';
  const canRun = isOn && !!adapter && !c.needsLogin;
  const askLogin = isOn && !!adapter?.loginRedirectUri && (c.needsLogin || c.status === 'error');
  const result = sync.data;
  const problem = c.lastError && serverText(mt, c.lastError);
  const doing = sync.isPending
    ? mt('Sending and reading, up to 15 seconds…')
    : check.isPending
      ? mt('Checking…')
      : login.isPending
        ? mt('Opening the login…')
        : '';

  return (
    <section className="sh-card sh-connections-card" aria-label={c.label}>
      <h2 className="sh-connections-name">{c.label}</h2>
      <p className="sh-muted">
        {platformName(c.platformId)} · {adapter ? serverText(mt, adapter.label) : c.adapter}
      </p>
      <p role="status">
        <span className={`sh-chip${STATUS_CLASS[c.status]}`}>
          {mt(CONNECTION_STATUS_LABEL[isOn && c.needsLogin ? 'login' : c.status])}
        </span>
      </p>
      {!adapter && (
        <p className="sh-note is-warn">
          {mt('This kind of connection is switched off on this server. Nothing is sent and no orders are read.')}
        </p>
      )}
      {isOn && problem && (
        <p className={`sh-note${c.status === 'error' ? ' is-warn' : ''}`}>
          {c.status === 'error' ? problem : mt('Last problem: {{reason}}', { reason: problem })}
        </p>
      )}
      {!isOn && <p className="sh-muted">{mt('Nothing is sent and no orders are read.')}</p>}
      {adapter?.unproven && (
        <p className="sh-muted">
          {mt(
            'Built from the documentation, not yet tried with a real account. Compare the first updates in the seller panel.',
          )}
        </p>
      )}
      <dl className="sh-connections-facts">
        <dt>{mt('Last check')}</dt>
        <dd>{c.lastCheckAt ? timeText(c.lastCheckAt) : mt('Not yet')}</dd>
        <dt>{mt('Last sync')}</dt>
        <dd>{c.lastSyncAt ? timeText(c.lastSyncAt) : mt('Not yet')}</dd>
        <dt>{mt('Pieces kept back')}</dt>
        <dd>{c.buffer.toLocaleString('en-IN')}</dd>
      </dl>
      <div role="status">
        {doing && <p>{doing}</p>}
        {!doing && result && (
          <p className="sh-note">
            {result.done || result.failed || result.waiting
              ? mt('{{done}} done, {{failed}} failed, {{waiting}} still waiting.', { ...result })
              : mt('Nothing new to send or read.')}
            {!!adapter?.platformIds && ` ${mt('Only products that are live there get stock and prices.')}`}
            {result.waiting > 0 && ` ${mt('The rest goes by itself in the next minutes.')}`}
          </p>
        )}
      </div>
      <div className="sh-row">
        {askLogin && button(mt('Log in at the marketplace'), () => login.mutate(), true)}
        {canRun && c.status !== 'new' && button(mt('Sync now'), () => sync.mutate(), !askLogin)}
        {canRun && button(mt('Check'), () => check.mutate(undefined))}
        {button(mt('Show updates'), () => set({ view: 'jobs', connection: c.id }))}
        {button(mt('Edit'), onEdit)}
        {isOn
          ? button(mt('Switch off'), () => check.mutate(false))
          : adapter && button(mt('Switch on'), () => check.mutate(true))}
        {button(mt('Delete'), () => {
          if (
            !window.confirm(
              mt('Delete the connection {{name}}? Its keys, updates and log go too. Your products and orders stay.', {
                name: c.label,
              }),
            )
          )
            return;
          remove.mutate();
          onDelete();
        })}
      </div>
    </section>
  );
}
