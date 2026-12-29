import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Phone, Plus, Smartphone } from 'lucide-react';
import { errorText } from '../components/ai-calling/callMeta';
import { EmptyState } from '../components/ai-calling/shared';
import { PageHeader } from '../components/PageHeader';
import { Dialer } from '../components/sim-phone/Dialer';
import { History } from '../components/sim-phone/History';
import { LiveCalls } from '../components/sim-phone/LiveCalls';
import { PairPhone } from '../components/sim-phone/PairPhone';
import { Phones } from '../components/sim-phone/Phones';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { simPhoneApi } from '../services/api';

const TABS = ['calls', 'sms', 'phones'] as const;
const LIVE_MS = 2000;

/** Calls and SMS through a paired Android phone's own SIM. */
export function SimPhone() {
  const { t } = useTranslation();
  useDocumentTitle(t('nav.simPhone'));
  const [tab, setTab] = useState<(typeof TABS)[number]>('calls');
  const [number, setNumber] = useState('');
  /** How many phones there were when the pairing window opened; null while it is closed. */
  const [pairingFrom, setPairingFrom] = useState<number | null>(null);
  const live = useQuery({ queryKey: ['sim-phone', 'live'], queryFn: simPhoneApi.live, refetchInterval: LIVE_MS });
  const phones = live.data?.phones ?? [];
  const refresh = () => {
    void live.refetch();
    // The phone tells the server a moment after a button is pressed; without this the page shows it 2 s later.
    window.setTimeout(() => void live.refetch(), 500);
  };
  // The history shows these calls too, so it follows them at once and not at its own slower pace.
  const queryClient = useQueryClient();
  const callStates = live.data?.calls.map(c => c.id + c.status).join();
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: ['sim-phone', 'calls'] });
  }, [callStates, queryClient]);
  // A new phone in the list means the code on screen was used.
  if (pairingFrom !== null && live.data && phones.length > pairingFrom) setPairingFrom(null);

  return (
    <div style={{ padding: '24px clamp(16px, 4vw, 32px)', maxWidth: 1240, margin: '0 auto' }}>
      <PageHeader
        title={t('nav.simPhone')}
        subtitle={t('simPhone.subtitle')}
        icon={<Phone size={24} />}
        action={{
          label: t('simPhone.pair.button'),
          onClick: () => setPairingFrom(phones.length),
          icon: <Plus size={16} />,
        }}
      />
      {pairingFrom !== null && <PairPhone onClose={() => setPairingFrom(null)} />}
      {live.error && (
        <p role="alert" style={{ color: '#ef4444' }}>
          {errorText(live.error, t('simPhone.loadFailed'))}
        </p>
      )}
      {!live.data ? (
        !live.error && (
          <div style={{ display: 'flex', justifyContent: 'center', padding: 40 }}>
            <Loader2 size={26} className="animate-spin" />
          </div>
        )
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
          {live.data.calls.length > 0 && (
            <div style={{ flex: '1 1 100%', display: 'grid', gap: 14 }}>
              <LiveCalls calls={live.data.calls} phones={phones} asOf={live.dataUpdatedAt} onChanged={refresh} />
            </div>
          )}
          <div style={{ flex: '1 1 280px' }}>
            {phones.length > 0 ? (
              <Dialer phones={phones} number={number} onNumber={setNumber} onChanged={refresh} />
            ) : (
              <EmptyState
                icon={<Smartphone size={28} />}
                title={t('simPhone.noPhone')}
                hint={t('simPhone.noPhoneHint')}
              />
            )}
          </div>
          <div style={{ display: 'grid', gap: 14, flex: '3 1 min(100%, 480px)', minWidth: 0 }}>
            <div role="tablist" style={{ display: 'flex', gap: 4, borderBottom: '1px solid var(--border)' }}>
              {TABS.map(id => (
                <button
                  key={id}
                  role="tab"
                  id={`sim-phone-tab-${id}`}
                  aria-controls="sim-phone-panel"
                  aria-selected={tab === id}
                  onClick={() => setTab(id)}
                  style={{
                    padding: '10px 14px',
                    background: 'none',
                    border: 'none',
                    borderBottom: `2px solid ${tab === id ? 'var(--primary)' : 'transparent'}`,
                    color: tab === id ? 'var(--text-primary)' : 'var(--text-secondary)',
                    fontWeight: tab === id ? 700 : 500,
                    cursor: 'pointer',
                  }}
                >
                  {t(`simPhone.tabs.${id}`)}
                </button>
              ))}
            </div>
            <div role="tabpanel" id="sim-phone-panel" aria-labelledby={`sim-phone-tab-${tab}`}>
              {tab === 'phones' ? (
                <Phones phones={phones} onChanged={refresh} />
              ) : (
                <History key={tab} kind={tab} phones={phones} onPick={setNumber} />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
