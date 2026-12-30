import { useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Settings } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import { rupees } from '../../../utils/walletFormat';
import { LoadError } from '../../LoadError';
import { useToast } from '../texts/useToast';
import { useFilters, useHub } from '../hub';
import { Pager, SearchBox } from '../kit';
import { serverText } from '../texts/serverText';
import { PRICING, pricingApi, useApplyPrices } from './api';
import { Calculation } from './Calculation';
import { MISSING_LABEL } from './labels';
import { firstPlatforms, newPrice, percent, signed, suggestedChanges } from './prices';
import { PricingSettingsForm } from './PricingSettingsForm';
import type { ApplyPrice, PriceCell, PriceRow } from './types';
import './pricing.css';

/** What each SKU brings in on each marketplace, and which price to ask there. */
export default function PricingTab() {
  const mt = useMt();
  const toast = useToast();
  const { can, open, platforms, platformName } = useHub();
  const filters = useFilters();
  const q = filters.get('q');
  const asked = filters.get('platforms').split(',');
  const fromLink = platforms.filter(p => asked.includes(p.id));
  const chosen = (fromLink.length ? fromLink : firstPlatforms(platforms)).map(p => p.id);

  const settings = useQuery({ queryKey: [...PRICING, 'settings'], queryFn: pricingApi.settings });
  const wanted = { platformIds: chosen.join(','), search: q, page: filters.page };
  const table = useQuery({
    queryKey: [...PRICING, 'table', wanted],
    queryFn: () => pricingApi.table(wanted),
    enabled: chosen.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 0, // a cost price or a fee can have changed in another tab
  });
  const topBar = useRef<HTMLDivElement>(null);
  const [marked, setMarked] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [shown, setShown] = useState<{ skuId: string; platformId: string } | null>(null);
  const [refused, setRefused] = useState<{ sku: string; platformId: string; reason: string }[]>([]);
  const apply = useApplyPrices(e => toast.error(mt('Could not save'), e.message));

  const rows = table.data?.items ?? [];
  const markedRows = rows.filter(r => marked.includes(r.skuId));
  const shownRow = rows.find(r => r.skuId === shown?.skuId);
  const shownCell = shownRow?.cells.find(c => c.platformId === shown?.platformId);

  const applyPrices = (items: ApplyPrice[]) => {
    const names = new Map(rows.map(r => [r.skuId, r.sku]));
    setRefused([]);
    apply.mutate(items, {
      onSuccess: result => {
        if (result.saved) toast.success(mt('Prices saved: {{count}}', { count: result.saved }));
        setRefused(result.refused.map(r => ({ ...r, sku: names.get(r.skuId) ?? r.skuId })));
      },
    });
  };
  const applySuggested = (platformId: string) => {
    const changes = suggestedChanges(markedRows, platformId);
    if (!changes.length || apply.isPending) return;
    const low = changes.filter(c => c.belowMin).length;
    const question = [
      mt('Prices to change on {{marketplace}}: {{count}}. Use the suggested prices?', {
        count: changes.length,
        marketplace: platformName(platformId),
      }),
      low && mt('Still under your minimum margin, because the MRP allows no more: {{count}}', { count: low }),
    ];
    if (window.confirm(question.filter(Boolean).join('\n\n')))
      applyPrices(changes.map(({ skuId, pricePaise }) => ({ skuId, platformId, pricePaise })));
  };
  const openProduct = (row: PriceRow) => open(`catalog?product=${row.productId}`);

  if (!platforms.length) return <p className="sh-muted">{mt('No marketplaces yet.')}</p>;
  return (
    <>
      <div className="sh-bar" ref={topBar}>
        <SearchBox value={q} onSearch={text => filters.set({ q: text })} label={mt('Search by SKU or product name')} />
        {settings.error ? (
          <LoadError
            message={mt('Could not load the settings: {{reason}}', { reason: serverText(mt, settings.error.message) })}
            onRetry={() => void settings.refetch()}
          />
        ) : (
          <button
            type="button"
            className="btn btn-secondary sh-small"
            disabled={!settings.data}
            onClick={() => setEditing(true)}
          >
            <Settings size={14} aria-hidden="true" /> {mt('Margin and tax settings')}
          </button>
        )}
      </div>
      <details className="sh-pricing-platforms">
        <summary>{mt('Marketplaces shown: {{names}}', { names: chosen.map(platformName).join(', ') })}</summary>
        <div className="sh-row" role="group" aria-label={mt('Marketplaces')}>
          {platforms.map(p => {
            const on = chosen.includes(p.id);
            const last = on && chosen.length === 1;
            return (
              <button
                key={p.id}
                type="button"
                className="btn btn-secondary sh-small"
                aria-pressed={on}
                aria-disabled={last}
                onClick={() => {
                  if (last) return;
                  const next = platforms.map(o => o.id).filter(id => (id === p.id ? !on : chosen.includes(id)));
                  filters.set({ platforms: next.join(','), page: filters.page });
                }}
              >
                {p.name}
              </button>
            );
          })}
        </div>
      </details>
      <p className="sh-muted sh-pricing-intro">
        {mt(
          'For one piece on each marketplace: your price, what comes to your bank, and your profit after fees, GST and cost. Press a price to see the full calculation or to change it.',
        )}
      </p>
      <div role="alert">
        {refused.length > 0 && (
          <div className="sh-note is-warn">
            <p>{mt('These prices were not changed:')}</p>
            <ul>
              {refused.map(r => (
                <li key={`${r.platformId} ${r.sku}`}>
                  {r.sku}, {platformName(r.platformId)}: {serverText(mt, r.reason)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {table.error ? (
        <LoadError
          message={mt('Could not load the prices: {{reason}}', { reason: serverText(mt, table.error.message) })}
          onRetry={() => void table.refetch()}
        />
      ) : !table.data ? (
        <p role="status">{mt('Loading…')}</p>
      ) : !rows.length ? (
        q || filters.page > 1 ? (
          <p className="sh-muted" role="status">
            {mt('Nothing found.')}{' '}
            <button
              type="button"
              className="sh-link"
              onClick={() => {
                topBar.current?.querySelector('input')?.focus(); // this button goes away, and the focus with it
                filters.set({ q: null });
              }}
            >
              {mt('Show all products')}
            </button>
          </p>
        ) : (
          <p className="sh-muted" role="status">
            {mt('No products yet. Add your products with their cost price first.')}{' '}
            {can('catalog') && (
              <button type="button" className="sh-link" onClick={() => open('catalog')}>
                {mt('Open the catalog')}
              </button>
            )}
          </p>
        )
      ) : (
        <>
          <div className="sh-row sh-pricing-bulk" role="group" aria-label={mt('Use suggested prices')}>
            <span role="status">
              {markedRows.length
                ? mt('Marked: {{count}}. Use the suggested prices on:', { count: markedRows.length })
                : mt('Mark products to use the suggested price of all of them at once.')}
            </span>
            {markedRows.length > 0 &&
              table.data.platforms.map(p => {
                const count = suggestedChanges(markedRows, p.id).length;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className="btn btn-secondary sh-small"
                    aria-disabled={!count || apply.isPending} // `disabled` would take the keyboard focus away
                    onClick={() => applySuggested(p.id)}
                  >
                    {p.name} ({count})
                  </button>
                );
              })}
          </div>
          <div
            className={`sh-table-wrap${table.isPlaceholderData ? ' sh-pricing-old' : ''}`}
            role="region"
            aria-label={mt('Prices')}
            aria-busy={table.isPlaceholderData}
            tabIndex={0}
          >
            <table className="sh-pricing-table">
              <thead>
                <tr>
                  <th scope="col">
                    <label className="sh-pricing-mark">
                      <input
                        type="checkbox"
                        aria-label={mt('Mark all products on this page')}
                        checked={markedRows.length === rows.length}
                        onChange={e => setMarked(e.target.checked ? rows.map(r => r.skuId) : [])}
                      />
                      {mt('Product')}
                    </label>
                  </th>
                  <th scope="col" className="sh-num">
                    {mt('Cost price')}
                  </th>
                  <th scope="col" className="sh-num">
                    {mt('MRP')}
                  </th>
                  <th scope="col" className="sh-num">
                    {mt('Catalog price')}
                  </th>
                  {table.data.platforms.map(p => (
                    <th key={p.id} scope="col">
                      {p.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.skuId}>
                    <th scope="row">
                      <label className="sh-pricing-mark">
                        <input
                          type="checkbox"
                          checked={marked.includes(row.skuId)}
                          onChange={e =>
                            setMarked(m => (e.target.checked ? [...m, row.skuId] : m.filter(id => id !== row.skuId)))
                          }
                        />
                        <span>
                          {row.sku}
                          <span className="sh-muted">{[row.name, row.color, row.size].filter(Boolean).join(', ')}</span>
                        </span>
                      </label>
                    </th>
                    <td className="sh-num">
                      {row.costPaise !== null ? (
                        rupees(row.costPaise)
                      ) : can('catalog') ? (
                        <button
                          type="button"
                          className="sh-link"
                          aria-label={`${mt('Add the cost price')}: ${row.sku}`}
                          onClick={() => openProduct(row)}
                        >
                          {mt('Add the cost price')}
                        </button>
                      ) : (
                        <span className="sh-muted">{mt('No cost price')}</span>
                      )}
                    </td>
                    <td className="sh-num">{row.mrpPaise === null ? '' : rupees(row.mrpPaise)}</td>
                    <td className="sh-num">{row.pricePaise === null ? '' : rupees(row.pricePaise)}</td>
                    {row.cells.map(cell => (
                      <Cell
                        key={cell.platformId}
                        row={row}
                        cell={cell}
                        best={row.best === cell.platformId && row.cells.length > 1}
                        busy={apply.isPending}
                        onOpen={() => setShown({ skuId: row.skuId, platformId: cell.platformId })}
                        onUse={pricePaise =>
                          applyPrices([{ skuId: row.skuId, platformId: cell.platformId, pricePaise }])
                        }
                      />
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager
            page={filters.page}
            limit={table.data.pageSize}
            total={table.data.total}
            onPage={page => filters.set({ page })}
          />
        </>
      )}
      {editing && settings.data && <PricingSettingsForm settings={settings.data} onClose={() => setEditing(false)} />}
      {shownRow && shownCell && (
        <Calculation
          row={shownRow}
          cell={shownCell}
          onProduct={can('catalog') ? () => openProduct(shownRow) : undefined}
          onClose={() => setShown(null)}
        />
      )}
    </>
  );
}

/** One SKU on one marketplace. */
function Cell({
  row,
  cell,
  best,
  busy,
  onOpen,
  onUse,
}: {
  row: PriceRow;
  cell: PriceCell;
  best: boolean;
  busy: boolean;
  onOpen: () => void;
  onUse: (pricePaise: number) => void;
}) {
  const mt = useMt();
  const { platformName } = useHub();
  const { payout, suggestion } = cell;
  const unknown = payout?.missing.length ? payout.missing : null;
  const price = cell.pricePaise === null ? mt('Set a price') : rupees(cell.pricePaise);
  const where = `${row.sku}, ${platformName(cell.platformId)}`;
  const money = (paise: number, pct: number) => ({ amount: rupees(Math.abs(paise)), percent: percent(pct) });
  return (
    <td className={`sh-pricing-cell${unknown ? ' is-unknown' : ''}`}>
      <div className="sh-row">
        <button
          type="button"
          className="sh-link sh-pricing-price"
          aria-label={`${price}, ${where}: ${mt('Show the calculation')}`}
          onClick={onOpen}
        >
          {price}
        </button>
        {cell.ownPrice && <span className="sh-chip">{mt('Own price')}</span>}
        {best && <span className="sh-chip is-ready">{mt('Best margin')}</span>}
      </div>
      {unknown ? (
        <p className="sh-muted">
          {mt('Profit not known. Missing: {{parts}}', { parts: unknown.map(m => mt(MISSING_LABEL[m])).join(', ') })}
        </p>
      ) : (
        payout && (
          <>
            <p>{mt('To your bank: {{amount}}', { amount: signed(payout.payout) })}</p>
            {payout.profit !== null && payout.marginPct !== null && (
              <p className={payout.profit < 0 ? 'sh-pricing-loss' : undefined}>
                {payout.profit < 0
                  ? mt('Loss: {{amount}} ({{percent}})', money(payout.profit, payout.marginPct))
                  : mt('Profit: {{amount}} ({{percent}})', money(payout.profit, payout.marginPct))}
              </p>
            )}
          </>
        )
      )}
      {suggestion && (
        <div className="sh-row sh-pricing-suggestion">
          <span>
            {mt('Suggested: {{price}} ({{percent}})', {
              price: rupees(suggestion.pricePaise),
              percent: percent(suggestion.marginPct),
            })}
          </span>
          {newPrice(cell) && (
            <button
              type="button"
              className="btn btn-secondary sh-small"
              aria-label={`${mt('Use it')}: ${rupees(suggestion.pricePaise)}, ${where}`}
              aria-disabled={busy}
              onClick={e => {
                if (busy) return;
                onUse(suggestion.pricePaise);
                // This button goes when the price is saved, and the focus with it.
                e.currentTarget.closest('td')?.querySelector('button')?.focus();
              }}
            >
              {mt('Use it')}
            </button>
          )}
          {suggestion.capped && <span className="sh-chip is-warn">{mt('MRP allows no more')}</span>}
          {suggestion.belowMin && <span className="sh-chip is-warn">{mt('Under your minimum margin')}</span>}
        </div>
      )}
    </td>
  );
}
