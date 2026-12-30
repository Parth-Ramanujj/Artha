import type { ReactNode } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useMt } from '../../../i18n/marketing';
import { sellerHubApi } from '../../../services/api';
import { rupees } from '../../../utils/walletFormat';
import { LoadError } from '../../LoadError';
import { useFilters, useHub } from '../hub';
import { dayText } from '../labels';
import { MISSING_LABEL } from '../pricing/labels';
import { percent, signed } from '../pricing/prices';
import { serverText } from '../texts/serverText';
import { analytics } from './api';
import { DayChart } from './DayChart';
import type { Analytics, MarketplaceSums } from './types';
import './analytics.css';

const PERIODS = [7, 30, 90];
const number = (n: number) => n.toLocaleString('en-IN');

/** What was sold in the last days, and what is left of it. */
export default function AnalyticsTab() {
  const mt = useMt();
  const filters = useFilters();
  const days = PERIODS.find(n => String(n) === filters.get('days')) ?? 30;
  const report = useQuery({
    queryKey: ['seller-hub', 'analytics', days],
    queryFn: () => analytics(days),
    placeholderData: keepPreviousData,
    staleTime: 0, // a cost price or a fee can have changed in another tab
  });
  const data = report.data;

  return (
    <>
      <div className="sh-bar">
        <div className="sh-row" role="group" aria-label={mt('Period')}>
          {PERIODS.map(n => (
            <button
              key={n}
              type="button"
              className="btn btn-secondary sh-small"
              aria-pressed={n === days}
              onClick={() => filters.set({ days: n })}
            >
              {mt('Last {{count}} days', { count: n })}
            </button>
          ))}
        </div>
        {data && (
          <span className="sh-muted" role="status">
            {mt('{{from}} to {{to}}', { from: dayText(data.from), to: dayText(data.to) })}
          </span>
        )}
      </div>
      {report.error ? (
        <LoadError
          message={mt('Could not load the numbers: {{reason}}', { reason: serverText(mt, report.error.message) })}
          onRetry={() => void report.refetch()}
        />
      ) : !data ? (
        <p role="status">{mt('Loading…')}</p>
      ) : (
        <div className={report.isPlaceholderData ? 'sh-analytics-old' : undefined} aria-busy={report.isPlaceholderData}>
          <Report data={data} />
        </div>
      )}
    </>
  );
}

function Report({ data }: { data: Analytics }) {
  const mt = useMt();
  const { can, open } = useHub();
  const link = (text: string, to: string) => (
    <button type="button" className="sh-link" onClick={() => open(to)}>
      {text}
    </button>
  );
  const readiness = useQuery({
    queryKey: ['seller-hub', 'readiness'],
    queryFn: sellerHubApi.readiness,
    enabled: can('onboarding'),
  });
  const marketplaces = readiness.data?.items;
  const readyCount = marketplaces?.filter(m => m.percent === 100).length ?? 0;
  const addCosts = can('catalog') && link(mt('Add cost prices'), 'catalog?issue=cost');
  return (
    <>
      <dl className="sh-stats sh-analytics-stats">
        <Stat label={mt('Orders')} value={number(data.orders)}>
          {mt('Without cancelled ones')}
        </Stat>
        <Stat label={mt('Orders today')} value={number(data.ordersToday)} />
        <Stat label={mt('Revenue')} value={rupees(data.revenuePaise)}>
          {mt('GST and returned orders included')}
        </Stat>
        {data.profitPaise === null ? (
          <Stat label={mt('Profit')} value={mt('Not known')}>
            {mt('Shown when cost prices are filled in')}
          </Stat>
        ) : (
          <Stat label={mt('Profit')} value={signed(data.profitPaise)}>
            {data.marginPct !== null && mt('Margin {{percent}}', { percent: percent(data.marginPct) })}
          </Stat>
        )}
        <Stat label={mt('Returns')} value={number(data.returns)}>
          {data.orders > 0 &&
            mt('{{percent}} of the orders, {{amount}}', {
              percent: percent((data.returns / data.orders) * 100),
              amount: rupees(data.returnsPaise),
            })}
        </Stat>
        {can('onboarding') && (
          <Stat
            label={mt('Ready marketplaces')}
            value={
              marketplaces
                ? mt('{{count}} of {{total}}', { count: readyCount, total: marketplaces.length })
                : readiness.error
                  ? mt('Not known')
                  : '…'
            }
          >
            {marketplaces &&
              (readyCount < marketplaces.length
                ? link(mt('See what is missing'), 'onboarding')
                : mt('You have all the papers and details they always ask for'))}
          </Stat>
        )}
        <Stat label={mt('Live listings')} value={number(data.liveListings)} />
        <Stat label={mt('Out of stock')} value={number(data.stockOuts)}>
          {data.stockOuts > 0 && can('stock') && link(mt('Show them'), 'stock?issue=out')}
        </Stat>
        <Stat label={mt('Failed updates')} value={number(data.failedSyncs)}>
          {data.failedSyncs > 0 && can('connections')
            ? link(mt('See what failed'), 'connections?jobs=dead')
            : mt('Stock and prices that did not reach a marketplace')}
        </Stat>
      </dl>
      {(data.piecesWithoutCost > 0 || (data.profitPaise !== null && data.piecesWithoutFees > 0)) && (
        <div className="sh-note is-warn">
          {data.piecesWithoutCost > 0 && (
            <p>
              {mt('Pieces sold without a cost price: {{count}} of {{total}}. Their profit is not counted.', {
                count: number(data.piecesWithoutCost),
                total: number(data.pieces),
              })}{' '}
              {addCosts}
            </p>
          )}
          {data.profitPaise !== null && data.piecesWithoutFees > 0 && (
            <p>
              {mt('Pieces with a fee or GST % that is not known: {{count}}. The real profit is lower than shown.', {
                count: number(data.piecesWithoutFees),
              })}
            </p>
          )}
        </div>
      )}
      {data.orders === 0 ? (
        <p className="sh-muted">{mt('No orders in these days. The charts and tables come with the first order.')}</p>
      ) : (
        <>
          <section className="sh-group sh-analytics-part">
            <h2>{mt('Per day')}</h2>
            <div className="sh-analytics-charts">
              <DayChart
                title={mt('Revenue per day (₹)')}
                daily={data.daily}
                value={d => d.revenuePaise / 100}
                text={n => rupees(Math.round(n * 100))}
              />
              <DayChart title={mt('Orders per day')} daily={data.daily} value={d => d.orders} text={number} />
            </div>
            <DayTable data={data} />
          </section>
          <section className="sh-group sh-analytics-part">
            <h2>{mt('Profit and loss per marketplace')}</h2>
            <Marketplaces data={data} />
          </section>
          <section className="sh-group sh-analytics-part">
            <h2>{mt('Top 10 products')}</h2>
            <TopSkus data={data} />
          </section>
        </>
      )}
    </>
  );
}

function Stat({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="sh-stat">
      <dt>{label}</dt>
      <dd>
        <strong>{value}</strong>
        {children && <span className="sh-muted">{children}</span>}
      </dd>
    </div>
  );
}

/** null: not one piece had a cost price. */
function Profit({ paise }: { paise: number | null }) {
  const mt = useMt();
  return paise === null ? <span className="sh-muted">{mt('Not known')}</span> : signed(paise);
}

/** The numbers of the two charts. Without a single profit that column would be empty: it is left out. */
function DayTable({ data }: { data: Analytics }) {
  const mt = useMt();
  const profit = data.profitPaise !== null;
  return (
    <details className="sh-analytics-days">
      <summary>{mt('Show these numbers as a table')}</summary>
      <div className="sh-table-wrap" role="region" aria-label={mt('Per day')} tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">{mt('Day')}</th>
              <Num head>{mt('Orders')}</Num>
              <Num head>{mt('Revenue')}</Num>
              {profit && <Num head>{mt('Profit')}</Num>}
            </tr>
          </thead>
          <tbody>
            {data.daily.map(d => (
              <tr key={d.day}>
                <th scope="row">{dayText(d.day)}</th>
                <Num>{number(d.orders)}</Num>
                <Num>{rupees(d.revenuePaise)}</Num>
                {profit && <Num>{d.profitPaise !== null && signed(d.profitPaise)}</Num>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Marketplaces({ data }: { data: Analytics }) {
  const mt = useMt();
  const { platformName } = useHub();
  const row = (name: string, sums: Omit<MarketplaceSums, 'platformId' | 'missing'>, marks?: ReactNode) => (
    <>
      <th scope="row">
        {name}
        {marks}
      </th>
      <Num>{number(sums.orders)}</Num>
      <Num>{rupees(sums.revenuePaise)}</Num>
      <Num>
        {signed(-sums.returnsPaise)}
        <span className="sh-muted">{mt('Orders returned: {{count}}', { count: number(sums.returns) })}</span>
      </Num>
      <Num>{signed(-sums.gstPaise)}</Num>
      <Num>{signed(-sums.feesPaise)}</Num>
      <Num>{signed(-sums.feeGstPaise)}</Num>
      <Num>{sums.costPaise || !sums.piecesWithoutCost ? signed(-sums.costPaise) : ''}</Num>
      <Num>
        <Profit paise={sums.profitPaise} />
      </Num>
      <Num>{sums.marginPct !== null && percent(sums.marginPct)}</Num>
    </>
  );
  return (
    <>
      <div className="sh-table-wrap" role="region" aria-label={mt('Profit and loss per marketplace')} tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">{mt('Marketplace')}</th>
              <Num head>{mt('Orders')}</Num>
              <Num head>{mt('Revenue')}</Num>
              <Num head>{mt('Returns')}</Num>
              <Num head>{mt('GST in the price')}</Num>
              <Num head>{mt('Fees')}</Num>
              <Num head>{mt('GST on fees')}</Num>
              <Num head>{mt('Cost of the goods')}</Num>
              <Num head>{mt('Profit')}</Num>
              <Num head>{mt('Margin')}</Num>
            </tr>
          </thead>
          <tbody>
            {data.marketplaces.map(m => (
              <tr key={m.platformId}>
                {row(
                  platformName(m.platformId),
                  m,
                  <>
                    {m.missing.length > 0 && (
                      <span className="sh-chip is-warn">
                        {mt('Missing: {{parts}}', { parts: m.missing.map(x => mt(MISSING_LABEL[x])).join(', ') })}
                      </span>
                    )}
                    {m.piecesWithoutCost > 0 && (
                      <span className="sh-chip is-warn">
                        {mt('Pieces without cost price: {{count}}', { count: number(m.piecesWithoutCost) })}
                      </span>
                    )}
                    {m.missing.length > 0 && m.profitPaise !== null && (
                      <span className="sh-muted">{mt('The real profit is lower')}</span>
                    )}
                  </>,
                )}
              </tr>
            ))}
          </tbody>
          {data.marketplaces.length > 1 && (
            <tfoot>
              <tr>{row(mt('Total'), data)}</tr>
            </tfoot>
          )}
        </table>
      </div>
      <p className="sh-muted sh-analytics-how">
        {mt(
          'Profit = revenue - returns - GST in the price - fees - cost. GST on fees is taken off too, unless you get it back (see the settings in Prices). Fees are calculated from the price list of the marketplace, not from its bill.',
        )}
      </p>
    </>
  );
}

function TopSkus({ data }: { data: Analytics }) {
  const mt = useMt();
  return (
    <div className="sh-table-wrap" role="region" aria-label={mt('Top 10 products')} tabIndex={0}>
      <table>
        <thead>
          <tr>
            <th scope="col">{mt('Product')}</th>
            <Num head>{mt('Pieces sold')}</Num>
            <Num head>{mt('Revenue')}</Num>
            {data.profitPaise !== null && <Num head>{mt('Profit')}</Num>}
          </tr>
        </thead>
        <tbody>
          {data.topSkus.map(s => (
            <tr key={s.sku}>
              <th scope="row">
                {s.sku}
                <span className="sh-muted">{s.name}</span>
              </th>
              <Num>{number(s.pieces)}</Num>
              <Num>{rupees(s.revenuePaise)}</Num>
              {data.profitPaise !== null && (
                <Num>
                  <Profit paise={s.profitPaise} />
                </Num>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Num({ head, children }: { head?: boolean; children: ReactNode }) {
  return head ? (
    <th scope="col" className="sh-num">
      {children}
    </th>
  ) : (
    <td className="sh-num">{children}</td>
  );
}
