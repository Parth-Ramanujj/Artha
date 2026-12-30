import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useMt } from '../../../i18n/marketing';
import { LoadError } from '../../LoadError';
import { useFilters, useHub } from '../hub';
import { serverText } from '../texts/serverText';
import { ORDERS, ordersApi } from './api';
import { ADVICE_LABEL, REASON_LABEL } from './labels';
import './orders.css';

const PERIODS = ['7', '30', '90', '365'];

/** How many orders came back, why, and of what. */
export default function ReturnsTab() {
  const mt = useMt();
  const { platformName, open } = useHub();
  const { get, set } = useFilters();
  const days = get('days') || '30';
  const returns = useQuery({ queryKey: [...ORDERS, 'returns', days], queryFn: () => ordersApi.returns(days) });
  const { data } = returns;
  const back = data ? data.returned + data.rto : 0;
  const top = data?.byReason.find(r => r.reason)?.reason;
  const share = (n: number) => Math.round((n / back) * 100);

  return (
    <>
      <div className="sh-bar">
        <p>{mt('Of the orders that left you, how many came back and why.')}</p>
        <div className="sh-row" role="group" aria-label={mt('Period')}>
          {PERIODS.map(p => (
            <button
              key={p}
              type="button"
              className="btn btn-secondary sh-small"
              aria-pressed={days === p}
              onClick={() => set({ days: p })}
            >
              {mt('{{n}} days', { n: p })}
            </button>
          ))}
        </div>
      </div>
      {returns.error && (
        <LoadError
          message={mt('Could not load the returns: {{reason}}', { reason: serverText(mt, returns.error.message) })}
          onRetry={() => void returns.refetch()}
        />
      )}
      {returns.isPending && <p role="status">{mt('Loading…')}</p>}
      {data && !data.shipped && (
        <p className="sh-note">
          {mt('No order left you in these days. Choose more days, or mark your orders shipped.')}
        </p>
      )}
      {data && data.shipped > 0 && (
        <>
          <div className="sh-stats">
            <div className="sh-stat">
              <strong>{data.ratePct}%</strong> {mt('Came back')}
            </div>
            <div className="sh-stat">
              <strong>{data.shipped}</strong> {mt('Orders sent')}
            </div>
            <div className="sh-stat">
              <strong>{data.returned}</strong> {mt('Returns from buyers')}
            </div>
            <div className="sh-stat">
              <strong>{data.rto}</strong> {mt('RTO: never reached the buyer')}
            </div>
          </div>
          {!back && <p className="sh-note">{mt('Nothing came back in these days.')}</p>}
          {back > 0 && (
            <>
              <section className="sh-group">
                <h2>{mt('Why they came back')}</h2>
                {top && (
                  <p className="sh-note">
                    <strong>{mt(REASON_LABEL[top])}:</strong> {mt(ADVICE_LABEL[top])}
                  </p>
                )}
                <Bars
                  headings={[mt('Reason'), mt('Orders'), mt('Part of all')]}
                  rows={data.byReason.map(r => ({
                    key: r.reason ?? '',
                    name: r.reason ? mt(REASON_LABEL[r.reason]) : mt('Reason not written down yet'),
                    numbers: [r.orders],
                    pct: share(r.orders),
                  }))}
                />
              </section>
              <section className="sh-group">
                <h2>{mt('By SKU')}</h2>
                <p className="sh-note">
                  {mt(
                    'A SKU far above the others: check its photos, size chart and packing first, and stop its ads until it is better.',
                  )}
                </p>
                <Bars
                  headings={[mt('SKU'), mt('Pieces sent'), mt('Pieces back'), mt('Return rate')]}
                  rows={data.bySku.map(s => ({
                    key: s.sku,
                    name: (
                      <>
                        <button
                          type="button"
                          className="sh-link"
                          aria-label={`${mt('Orders')}: ${s.sku}`}
                          onClick={() => open(`orders?q=${encodeURIComponent(s.sku)}`)}
                        >
                          {s.sku}
                        </button>
                        <div className="sh-muted">{s.name}</div>
                      </>
                    ),
                    numbers: [s.sold, s.returned],
                    pct: s.ratePct,
                  }))}
                />
              </section>
              <section className="sh-group">
                <h2>{mt('By marketplace')}</h2>
                <Bars
                  headings={[mt('Marketplace'), mt('Orders sent'), mt('Orders back'), mt('Return rate')]}
                  rows={data.byPlatform.map(p => ({
                    key: p.platformId,
                    name: platformName(p.platformId),
                    numbers: [p.sold, p.returned],
                    pct: p.ratePct,
                  }))}
                />
              </section>
            </>
          )}
        </>
      )}
    </>
  );
}

/** A table whose last column is a percentage with a bar. */
function Bars({
  headings,
  rows,
}: {
  headings: string[];
  rows: { key: string; name: ReactNode; numbers: number[]; pct: number }[];
}) {
  return (
    <div className="sh-table-wrap">
      <table>
        <thead>
          <tr>
            {headings.map((heading, n) => (
              <th key={heading} scope="col" className={n && n < headings.length - 1 ? 'sh-num' : undefined}>
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.key}>
              <th scope="row">{r.name}</th>
              {r.numbers.map((n, i) => (
                <td key={i} className="sh-num">
                  {n}
                </td>
              ))}
              <td className="sh-orders-share">
                {r.pct}%
                <span aria-hidden="true">
                  <span style={{ width: `${Math.min(100, r.pct)}%` }} />
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
