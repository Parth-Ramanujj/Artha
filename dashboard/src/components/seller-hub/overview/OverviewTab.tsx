import { useQuery } from '@tanstack/react-query';
import { CircleCheck, Circle } from 'lucide-react';
import { LoadError } from '../../LoadError';
import { useMt } from '../../../i18n/marketing';
import { TAB_AREA, useHub, type HubTab } from '../hub';
import { Alerts, LevelChip } from './Alerts';
import { AlertSettingsPart } from './AlertSettingsPart';
import { OVERVIEW, overviewApi } from './api';
import { STEP_LABEL } from './labels';
import './overview.css';
import { serverText } from '../texts/serverText';

/** What needs this person now, and how far the business is on each marketplace. */
export default function OverviewTab() {
  const mt = useMt();
  const { can, open } = useHub();
  const overview = useQuery({
    queryKey: OVERVIEW,
    queryFn: overviewApi.overview,
    staleTime: 0, // every other tab changes something that is counted here
    refetchInterval: 60_000, // as often as the number in the menu, so that the two agree
  });
  /** The role may include a tab that the permissions of this login leave out. */
  const opens = (link: string | null) => {
    const tab = link?.split('?')[0];
    return !!tab && tab in TAB_AREA && can(TAB_AREA[tab as HubTab]);
  };

  if (overview.error && !overview.data)
    return (
      <LoadError
        message={mt('Could not load the overview: {{reason}}', { reason: serverText(mt, overview.error.message) })}
        onRetry={() => void overview.refetch()}
      />
    );
  if (!overview.data) return <p role="status">{mt('Loading…')}</p>;

  const { readiness, listings, alerts, unread } = overview.data;
  const steps = overview.data.gettingStarted.filter(s => opens(s.link));
  const actions = overview.data.actions.filter(a => opens(a.link));
  const done = steps.filter(s => s.done).length;
  const openButton = (link: string, about: string, text = mt('Open')) => (
    <button
      type="button"
      className="btn btn-secondary sh-small"
      aria-label={`${text}: ${about}`}
      onClick={() => open(link)}
    >
      {text}
    </button>
  );

  return (
    <>
      {done < steps.length && (
        <section className="sh-group" aria-labelledby="sh-overview-start">
          <h2 id="sh-overview-start">
            {mt('Getting started: {{done}} of {{total}} done', { done, total: steps.length })}
          </h2>
          <ol className="sh-overview-list">
            {steps.map(s => (
              <li key={s.key}>
                <p className="sh-row">
                  {s.done ? (
                    <CircleCheck size={18} aria-hidden="true" className="sh-overview-done" />
                  ) : (
                    <Circle size={18} aria-hidden="true" />
                  )}
                  {mt(STEP_LABEL[s.key])} {s.done && <span className="sh-chip is-ready">{mt('Done')}</span>}
                </p>
                {!s.done && openButton(s.link, mt(STEP_LABEL[s.key]), mt('Start'))}
              </li>
            ))}
          </ol>
        </section>
      )}

      <section className="sh-group" aria-labelledby="sh-overview-now">
        <h2 id="sh-overview-now">{mt('What needs you now')}</h2>
        {actions.length ? (
          <ul className="sh-overview-list">
            {actions.map(a => (
              <li key={`${a.link} ${a.text}`}>
                <p className="sh-row">
                  <LevelChip level={a.level} /> <span>{serverText(mt, a.text)}</span>
                </p>
                {openButton(a.link, serverText(mt, a.text))}
              </li>
            ))}
          </ul>
        ) : (
          <p className="sh-muted">{mt('Nothing needs you right now.')}</p>
        )}
      </section>

      <Alerts newest={alerts} unread={unread} opens={opens} />

      {listings && (
        <section className="sh-group" aria-labelledby="sh-overview-listings">
          <div className="sh-bar">
            <h2 id="sh-overview-listings" className="sh-overview-title">
              {mt('Your products on each marketplace')}
            </h2>
            {opens('listings') && openButton('listings', mt('Listings'))}
          </div>
          {listings.length ? (
            <div
              className="sh-table-wrap"
              role="region"
              aria-label={mt('Your products on each marketplace')}
              tabIndex={0}
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">{mt('Marketplace')}</th>
                    <th scope="col" className="sh-num">
                      {mt('Live')}
                    </th>
                    <th scope="col" className="sh-num">
                      {mt('Submitted')}
                    </th>
                    <th scope="col" className="sh-num">
                      {mt('Rejected')}
                    </th>
                    <th scope="col" className="sh-num">
                      {mt('Draft')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {listings.map(l => (
                    <tr key={l.platformId}>
                      <th scope="row">{l.name}</th>
                      {[l.live, l.submitted, l.rejected, l.draft].map((n, i) => (
                        <td key={i} className="sh-num">
                          {n.toLocaleString('en-IN')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="sh-muted">{mt('No product is on a marketplace yet. Start under Listings.')}</p>
          )}
        </section>
      )}

      {readiness && (
        <section className="sh-group" aria-labelledby="sh-overview-ready">
          <div className="sh-bar">
            <h2 id="sh-overview-ready" className="sh-overview-title">
              {mt('Papers and details ready for each marketplace')}
            </h2>
            {opens('onboarding') && openButton('onboarding', mt('Onboarding'))}
          </div>
          <ul className="sh-overview-ready">
            {readiness.map(r => (
              <li key={r.platformId}>
                <strong>{r.name}</strong>
                <span>{mt('{{percent}}% ready', { percent: r.percent })}</span>
                {r.missing > 0 ? (
                  <span className="sh-chip is-missing">{mt('{{count}} still missing', { count: r.missing })}</span>
                ) : (
                  <span className="sh-chip is-ready">{mt('Nothing missing')}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {can('connections') && <AlertSettingsPart />}

      <section className="sh-group" aria-labelledby="sh-overview-how">
        <h2 id="sh-overview-how">{mt('What Artha does by itself, and what not')}</h2>
        <p>
          {mt(
            'Artha sends your stock and prices to connected marketplaces by itself, and reads their new orders. It does not make new listings there: Artha fills the file of the marketplace, and you upload it in the seller panel. A marketplace without a connection works with files only: files for stock and prices are under Listings, and order files go in under Orders.',
          )}
        </p>
      </section>
    </>
  );
}
