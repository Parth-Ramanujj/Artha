import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useToast } from './texts/useToast';
import { useMt } from '../../i18n/marketing';
import { sellerHubApi } from '../../services/api';
import type { ChannelStatus, PlatformReadiness, SellerChannel, SellerPlatform } from '../../types/sellerHub';
import { ChannelModal } from './ChannelModal';
import { CATEGORY_LABEL, STATUS_LABEL, dayText, keysOf, stepsOf } from './labels';

type View = 'board' | 'table';
const VIEW_KEY = 'seller-hub-view';
const CHANNELS = ['seller-hub', 'channels'];
const STATUS_CHANGE = ['seller-hub', 'status'];
const IN_PROGRESS: ChannelStatus[] = ['documents_ready', 'applied', 'under_review', 'approved'];

/** A marketplace the business has not touched has no row on the server yet. */
const NO_ROW: Omit<SellerChannel, 'platformId'> = {
  id: '',
  businessId: '',
  status: 'not_started',
  doneSteps: [],
  appliedOn: null,
  sellerId: null,
  contact: null,
  panelUrl: null,
  notes: null,
  createdAt: '',
  updatedAt: '',
};

function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'table' ? 'table' : 'board';
  } catch {
    return 'board';
  }
}

const selectId = (platformId: string) => `sh-status-${platformId}`;

interface Props {
  platforms: SellerPlatform[];
  channels: SellerChannel[];
  /** Empty until it is loaded. */
  readiness: PlatformReadiness[];
  /** Left out for a key that cannot open those tabs. */
  onOpenTab?: (tab: 'profile' | 'documents') => void;
}

/** Where each application stands, as a board or a table. */
export function OnboardingTab({ platforms, channels, readiness, onOpenTab }: Props) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const [view, setView] = useState(savedView);
  const [open, setOpen] = useState<SellerPlatform | null>(null);

  // A card that changes column is a new element, so the keyboard focus on it is lost: give it back, once.
  const refocus = useRef('');
  useEffect(() => {
    const id = refocus.current;
    refocus.current = '';
    if (id && document.activeElement === document.body) document.getElementById(id)?.focus();
  }, [channels]);

  const show = (platformId: string, status: ChannelStatus) => {
    refocus.current = selectId(platformId);
    qc.setQueryData<{ items: SellerChannel[] }>(CHANNELS, ({ items } = { items: [] }) => ({
      items: items.some(c => c.platformId === platformId)
        ? items.map(c => (c.platformId === platformId ? { ...c, status } : c))
        : [...items, { ...NO_ROW, platformId, status }],
    }));
  };
  const move = useMutation({
    mutationKey: STATUS_CHANGE,
    // One at a time, so two quick changes of one card reach the server in order.
    scope: { id: 'seller-hub-status' },
    mutationFn: (v: { platform: SellerPlatform; from: ChannelStatus; to: ChannelStatus }) =>
      sellerHubApi.saveChannel(v.platform.id, { status: v.to }),
    onMutate: async v => {
      await qc.cancelQueries({ queryKey: CHANNELS });
      show(v.platform.id, v.to);
    },
    onError: (e, v) => {
      show(v.platform.id, v.from);
      toast.error(mt('Could not change the status of {{name}}', { name: v.platform.name }), e.message);
    },
    onSettled: () => {
      // Only after the last change: an earlier reload would show the old status of the ones still waiting.
      if (qc.isMutating({ mutationKey: STATUS_CHANGE }) === 1) void qc.invalidateQueries({ queryKey: ['seller-hub'] });
    },
  });

  const pickView = (next: View) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // storage unavailable: the choice holds until the page is left
    }
  };

  const byPlatform = new Map(channels.map(c => [c.platformId, c]));
  const readinessOf = new Map(readiness.map(r => [r.platformId, r]));
  const rows = platforms
    .filter(p => p.isActive)
    .map(platform => ({
      platform,
      channel: byPlatform.get(platform.id) ?? { ...NO_ROW, platformId: platform.id },
      percent: readinessOf.get(platform.id)?.percent,
    }));
  const count = (statuses: ChannelStatus[]) => rows.filter(r => statuses.includes(r.channel.status)).length;

  const stepsText = ({ platform, channel }: (typeof rows)[number]) => {
    const steps = stepsOf(platform);
    return mt('Steps {{done}} of {{all}}', {
      done: steps.filter(s => channel.doneSteps.includes(s)).length,
      all: steps.length,
    });
  };
  const statusSelect = ({ platform, channel }: (typeof rows)[number]) => (
    <select
      id={selectId(platform.id)}
      className="sh-select"
      aria-label={mt('Status of {{name}}', { name: platform.name })}
      value={channel.status}
      onChange={e => move.mutate({ platform, from: channel.status, to: e.target.value as ChannelStatus })}
    >
      {keysOf(STATUS_LABEL).map(s => (
        <option key={s} value={s}>
          {mt(STATUS_LABEL[s])}
        </option>
      ))}
    </select>
  );
  const detailsButton = (platform: SellerPlatform) => (
    <button
      type="button"
      className="btn btn-secondary sh-small"
      aria-label={`${mt('Details')}: ${platform.name}`}
      onClick={() => setOpen(platform)}
    >
      {mt('Details')}
    </button>
  );

  if (!rows.length) return <p className="sh-muted">{mt('No marketplaces yet.')}</p>;

  return (
    <>
      <div className="sh-bar">
        <span>
          {mt('{{live}} live, {{busy}} in progress, {{total}} marketplaces', {
            live: count(['live']),
            busy: count(IN_PROGRESS),
            total: rows.length,
          })}
        </span>
        <div className="sh-row" role="group" aria-label={mt('Show as')}>
          <button
            type="button"
            className="btn btn-secondary sh-small"
            aria-pressed={view === 'board'}
            onClick={() => pickView('board')}
          >
            {mt('Board')}
          </button>
          <button
            type="button"
            className="btn btn-secondary sh-small"
            aria-pressed={view === 'table'}
            onClick={() => pickView('table')}
          >
            {mt('Table')}
          </button>
        </div>
      </div>

      {view === 'board' ? (
        <div className="sh-board" role="region" aria-label={mt('Board')} tabIndex={0}>
          {keysOf(STATUS_LABEL).map(status => (
            <section key={status} className="sh-column" aria-labelledby={`sh-column-${status}`}>
              <h2 id={`sh-column-${status}`}>
                {mt(STATUS_LABEL[status])} <span className="sh-count">{count([status])}</span>
              </h2>
              {rows
                .filter(r => r.channel.status === status)
                .map(r => (
                  <div key={r.platform.id} className="sh-card">
                    <h3>{r.platform.name}</h3>
                    {r.platform.needsApproval && <span className="sh-chip">{mt('Needs approval')}</span>}
                    {r.percent !== undefined && (
                      <span className="sh-muted">{mt('Papers {{percent}}%', { percent: r.percent })}</span>
                    )}
                    <span className="sh-muted">{stepsText(r)}</span>
                    {r.channel.appliedOn && (
                      <span className="sh-muted">
                        {mt('Applied on {{date}}', { date: dayText(r.channel.appliedOn) })}
                      </span>
                    )}
                    {statusSelect(r)}
                    {detailsButton(r.platform)}
                  </div>
                ))}
            </section>
          ))}
        </div>
      ) : (
        <div className="sh-table-wrap" role="region" aria-label={mt('Table')} tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">{mt('Marketplace')}</th>
                <th scope="col">{mt('Group')}</th>
                <th scope="col">{mt('Approval')}</th>
                <th scope="col">{mt('Papers')}</th>
                <th scope="col">{mt('Steps')}</th>
                <th scope="col">{mt('Status')}</th>
                <th scope="col">{mt('Applied on')}</th>
                <th scope="col">{mt('Seller id')}</th>
                <th scope="col">{mt('Details')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.platform.id}>
                  <th scope="row">{r.platform.name}</th>
                  <td>{mt(CATEGORY_LABEL[r.platform.category])}</td>
                  <td>{r.platform.needsApproval ? mt('Needs approval') : mt('Not needed')}</td>
                  <td>{r.percent !== undefined && `${r.percent}%`}</td>
                  <td>{stepsText(r)}</td>
                  <td>{statusSelect(r)}</td>
                  <td>{r.channel.appliedOn && dayText(r.channel.appliedOn)}</td>
                  <td>{r.channel.sellerId}</td>
                  <td>{detailsButton(r.platform)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {open && (
        <ChannelModal
          platform={open}
          channel={byPlatform.get(open.id)}
          readiness={readinessOf.get(open.id)}
          onOpenTab={onOpenTab}
          onClose={() => setOpen(null)}
          onSaved={stillOpen => {
            // Set before the reload: a new status moves the card, and with it the button that opened this window.
            refocus.current = selectId(open.id);
            if (stillOpen) setOpen(null); // closed meanwhile, another window can be open
            void qc.invalidateQueries({ queryKey: ['seller-hub'] });
          }}
        />
      )}
    </>
  );
}
