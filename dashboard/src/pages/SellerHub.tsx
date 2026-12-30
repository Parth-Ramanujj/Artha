import { Suspense, useCallback, useEffect, useMemo, useRef, type ComponentType } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMt } from '../i18n/marketing';
import { sellerHubApi } from '../services/api';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useRole } from '../hooks/useRole';
import { PageHeader } from '../components/PageHeader';
import { LoadError } from '../components/LoadError';
import { PageTabs } from '../components/growth/PageTabs';
import { HubContext, ME, TAB_AREA, myRole, type Hub, type HubTab, type SellerArea } from '../components/seller-hub/hub';
import { OnboardingTab } from '../components/seller-hub/OnboardingTab';
import { ProfileTab } from '../components/seller-hub/ProfileTab';
import { DocumentsTab } from '../components/seller-hub/DocumentsTab';
import { MarketplacesTab } from '../components/seller-hub/MarketplacesTab';
import { expiryState, indiaToday } from '../components/seller-hub/labels';
import { serverText } from '../components/seller-hub/texts/serverText';
import { isRouteAllowed } from '../utils/features';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import './SellerHub.css';

/** The tabs with their own folder. The other four are small, and on this page already. */
const LAZY: Partial<Record<HubTab, ComponentType>> = {
  overview: lazyWithRetry(() => import('../components/seller-hub/overview/OverviewTab')),
  catalog: lazyWithRetry(() => import('../components/seller-hub/catalog/CatalogTab')),
  photos: lazyWithRetry(() => import('../components/seller-hub/photos/PhotosTab')),
  stock: lazyWithRetry(() => import('../components/seller-hub/stock/StockTab')),
  listings: lazyWithRetry(() => import('../components/seller-hub/listings/ListingsTab')),
  orders: lazyWithRetry(() => import('../components/seller-hub/orders/OrdersTab')),
  returns: lazyWithRetry(() => import('../components/seller-hub/orders/ReturnsTab')),
  pricing: lazyWithRetry(() => import('../components/seller-hub/pricing/PricingTab')),
  payments: lazyWithRetry(() => import('../components/seller-hub/payments/PaymentsTab')),
  analytics: lazyWithRetry(() => import('../components/seller-hub/analytics/AnalyticsTab')),
  connections: lazyWithRetry(() => import('../components/seller-hub/connections/ConnectionsTab')),
  team: lazyWithRetry(() => import('../components/seller-hub/team/TeamTab')),
};

type Group = 'overview' | 'products' | 'listings' | 'orders' | 'money' | 'connections' | 'setup';
const GROUPS: Record<Group, HubTab[]> = {
  overview: ['overview'],
  products: ['catalog', 'photos', 'stock'],
  listings: ['listings'],
  orders: ['orders', 'returns'],
  money: ['pricing', 'payments', 'analytics'],
  connections: ['connections'],
  setup: ['onboarding', 'profile', 'documents', 'marketplaces', 'team'],
};
const groupOf = (tab: HubTab) => (Object.keys(GROUPS) as Group[]).find(g => GROUPS[g].includes(tab))!;

/** Selling on marketplaces: products, listings, orders, money, and the applications. */
export function SellerHub() {
  const mt = useMt();
  useDocumentTitle('Seller Hub');
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { allowedFeatures } = useRole();
  // Two permissions: the board, and the business details with the papers. The page opens with either.
  const board = isRouteAllowed('/seller-hub', allowedFeatures);
  const papers = isRouteAllowed('/seller-papers', allowedFeatures);
  const me = useQuery({ queryKey: ME, queryFn: myRole, enabled: board });
  const areas = me.data?.areas;
  const can = useCallback(
    (area: SellerArea) =>
      area === 'papers' ? papers && (!board || !!areas?.includes(area)) : board && !!areas?.includes(area),
    [areas, board, papers],
  );
  const known = !board || !!areas;

  const tabs = useMemo(() => (Object.keys(TAB_AREA) as HubTab[]).filter(t => can(TAB_AREA[t])), [can]);
  const asked = params.get('tab');
  // Derived, not stored: the permissions can change after the first render, when the server confirms them.
  const tab = asked && asked in TAB_AREA ? (asked as HubTab) : tabs[0];
  const refused = known && !!tab && !tabs.includes(tab);

  const platforms = useQuery({
    queryKey: ['seller-hub', 'platforms'],
    queryFn: sellerHubApi.platforms,
    enabled: board,
  });
  const channels = useQuery({
    queryKey: ['seller-hub', 'channels'],
    queryFn: sellerHubApi.channels,
    enabled: can('onboarding') && tab === 'onboarding',
  });
  const readiness = useQuery({
    queryKey: ['seller-hub', 'readiness'],
    queryFn: sellerHubApi.readiness,
    enabled: can('onboarding') && tab === 'onboarding',
  });
  // On every tab: the warning about papers that expire needs them.
  const documents = useQuery({
    queryKey: ['seller-hub', 'documents'],
    queryFn: sellerHubApi.documents,
    enabled: can('papers'),
  });
  const profile = useQuery({
    queryKey: ['seller-hub', 'profile'],
    queryFn: sellerHubApi.profile,
    enabled: can('papers') && tab === 'profile',
  });
  const queries = [
    ...(board ? [me, platforms] : []),
    ...(can('onboarding') && tab === 'onboarding' ? [channels, readiness] : []),
    ...(can('papers') ? [documents] : []),
    ...(can('papers') && tab === 'profile' ? [profile] : []),
  ];
  const error = queries.find(q => q.error)?.error;

  const today = indiaToday();
  const expiring = documents.data?.items.filter(d => expiryState(d.expiresOn, today)).length ?? 0;
  const opening = useRef<string | null>(null);
  const open = useCallback(
    (link: string) => {
      const [id, filters] = link.split('?');
      opening.current = id;
      void navigate(`/seller-hub?tab=${id}${filters ? `&${filters}` : ''}`);
    },
    [navigate],
  );
  // The link that was pressed is gone when the other tab is there. That takes a while when its code still has to load,
  // and never happens when a question about unsaved text was answered with No.
  useEffect(() => {
    const id = opening.current;
    opening.current = null;
    if (!id || id !== params.get('tab')) return;
    (document.getElementById(`tab-${id}`) ?? document.getElementById(`tab-group-${groupOf(id as HubTab)}`))?.focus();
  }, [params]);
  const role = me.data?.role ?? 'owner';
  const hub = useMemo<Hub>(() => {
    const items = platforms.data?.items ?? [];
    return {
      role,
      can,
      platforms: items.filter(p => p.isActive),
      platformName: id =>
        id === 'direct'
          ? mt('Own sale')
          : id === 'shopify'
            ? mt('Own store (Shopify)')
            : (items.find(p => p.id === id)?.name ?? id),
      open,
    };
  }, [can, mt, open, platforms.data, role]);

  const label: Record<HubTab, string> = {
    overview: mt('Overview'),
    catalog: mt('Catalog'),
    photos: mt('Photos'),
    stock: mt('Stock'),
    listings: mt('Listings'),
    orders: mt('Orders'),
    returns: mt('Returns'),
    pricing: mt('Prices'),
    payments: mt('Payments'),
    analytics: mt('Analytics'),
    connections: mt('Connections'),
    onboarding: mt('Onboarding'),
    profile: mt('Business details'),
    documents: mt('Documents'),
    marketplaces: mt('Marketplaces'),
    team: mt('Team'),
  };
  const groupLabel: Record<Group, string> = {
    overview: label.overview,
    products: mt('Products'),
    listings: label.listings,
    orders: label.orders,
    money: mt('Money'),
    connections: label.connections,
    setup: mt('Setup'),
  };
  const group = tab && groupOf(tab);
  const groups = (Object.keys(GROUPS) as Group[]).filter(g => GROUPS[g].some(t => tabs.includes(t)));
  const inGroup = group ? GROUPS[group].filter(t => tabs.includes(t)) : [];

  const panel = () => {
    if (!tab || !known) return null;
    if (tab === 'profile') return profile.data && <ProfileTab profile={profile.data} />;
    if (tab === 'documents') return documents.data && <DocumentsTab list={documents.data} />;
    if (tab === 'marketplaces') return platforms.data && <MarketplacesTab platforms={platforms.data.items} />;
    if (tab === 'onboarding')
      return (
        platforms.data &&
        channels.data && (
          <OnboardingTab
            platforms={platforms.data.items}
            channels={channels.data.items}
            readiness={readiness.data?.items ?? []}
            onOpenTab={can('papers') ? open : undefined}
          />
        )
      );
    const Tab = LAZY[tab]!;
    return platforms.data && <Tab />;
  };

  return (
    <div className="seller-hub-page">
      <PageHeader title={mt('Seller Hub')} subtitle={mt('Your products on every marketplace, from one place')} />
      <div role="status">
        {expiring > 0 && (
          <p className="sh-note is-warn">
            {expiring === 1
              ? mt('1 paper expires within 30 days or has expired')
              : mt('{{count}} papers expire within 30 days or have expired', { count: expiring })}{' '}
            <button
              type="button"
              className="btn btn-secondary sh-small"
              disabled={tab === 'documents'}
              onClick={() => open('documents')}
            >
              {mt('Show papers')}
            </button>
          </p>
        )}
      </div>
      {groups.length > 1 && (
        <PageTabs
          tabs={groups.map(g => ({ id: `group-${g}`, label: groupLabel[g] }))}
          value={`group-${group}`}
          onChange={id => {
            const next = GROUPS[id.slice('group-'.length) as Group].find(t => tabs.includes(t))!;
            if (id !== `group-${group}`) void navigate(`/seller-hub?tab=${next}`);
          }}
          label={mt('Seller Hub')}
          prefix="sh"
        />
      )}
      {inGroup.length > 1 && (
        <PageTabs
          tabs={inGroup.map(id => ({ id, label: label[id] }))}
          value={tab}
          onChange={id => id !== tab && void navigate(`/seller-hub?tab=${id}`)}
          label={groupLabel[group]}
          prefix="sh-sub"
        />
      )}
      {error && (
        <LoadError
          message={mt('Could not load Seller Hub: {{reason}}', { reason: serverText(mt, error.message) })}
          onRetry={() => queries.filter(q => q.error).forEach(q => void q.refetch())}
        />
      )}
      <div role="tabpanel" id="page-panel" aria-labelledby={inGroup.length > 1 ? `tab-${tab}` : `tab-group-${group}`}>
        {refused ? (
          <p className="sh-note is-warn">
            {mt('Your role in the Seller Hub does not include this. Ask the owner of the business.')}
          </p>
        ) : (
          <HubContext value={hub}>
            <Suspense fallback={<p role="status">{mt('Loading…')}</p>}>
              {panel() || (!error && <p role="status">{mt('Loading…')}</p>)}
            </Suspense>
          </HubContext>
        )}
      </div>
    </div>
  );
}
