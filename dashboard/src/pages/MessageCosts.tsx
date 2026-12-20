import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { IndianRupee, Lightbulb, Copy, Wallet, Receipt } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { LoadError } from '../components/LoadError';
import { useToast } from '../components/Toast';
import { useMt } from '../i18n/marketing';
import type { Mt } from '../i18n/plainMt';
import { useRole } from '../hooks/useRole';
import { messageCostsApi, sessionApi, type CostSuggestion } from '../services/api';
import { canManageOwnBusiness } from '../utils/features';
import { copyToClipboard } from '../utils/clipboard';
import './MessageCosts.css';

const PERIODS = [7, 30, 90] as const;
// English keys: the texts are translated with mt() where they are shown.
const CATEGORY_LABEL: Record<string, string> = {
  marketing: 'Marketing',
  marketing_lite: 'Marketing (lite)',
  utility: 'Utility',
  authentication: 'Authentication',
  service: 'Replies',
  unknown: 'Not reported yet',
};
const category = (mt: Mt, c: string) => (CATEGORY_LABEL[c] ? mt(CATEGORY_LABEL[c]) : c);

/** A tip's title and advice in the chosen language; an older server without `count` sends English. */
function tipText(mt: Mt, t: CostSuggestion): { title: string; detail: string } {
  if (t.count === undefined) return { title: t.title, detail: t.detail };
  const n = t.count;
  switch (t.id) {
    case 'paid_in_window':
      return {
        title: mt('{{n}} paid messages went to people who had just messaged you', { n }),
        detail: mt(
          'Within 24 hours of their message, a normal reply is free for the first 1,000 a month per number, but every template is charged. Reply from Chats, or leave these people out of campaigns.',
        ),
      };
    case 'marketing_share':
      return {
        title: mt('{{n}}% of paid messages are Marketing', { n }),
        detail: mt(
          'If some of them are updates about something the person already did (registration, order, appointment), make them Utility templates: about 7 times cheaper. Use "Check with AI" in the template builder.',
        ),
      };
    case 'failed_numbers':
      return {
        title: n === 1 ? mt('1 number failed more than once') : mt('{{n}} numbers failed more than once', { n }),
        detail: mt(
          'They are probably not on WhatsApp or have blocked you. Remove them from your lists, so campaigns finish faster and your number keeps a good rating.',
        ),
      };
    case 'too_frequent':
      return {
        title: mt('{{n}} people got more than 3 marketing messages this week', { n }),
        detail: mt('Meta limits marketing messages per person, and people who get too many block you. Keep it to 2 or 3 a week.'),
      };
    case 'no_replies':
      return {
        title: mt('{{n}} people got 3 or more paid messages and never replied', { n }),
        detail: mt('Pause them for a while or try a different message. More messages to them are likely wasted money.'),
      };
  }
}
const inr = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** What WhatsApp messages cost, where the money goes, and how to spend less. */
export function MessageCosts() {
  const toast = useToast();
  const mt = useMt();
  const queryClient = useQueryClient();
  const { role, allowedFeatures } = useRole();
  const canSetBudget = canManageOwnBusiness(role, allowedFeatures);
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const [budgetDraft, setBudgetDraft] = useState<string | null>(null);

  const summary = useQuery({ queryKey: ['message-costs', 'summary', days], queryFn: () => messageCostsApi.summary(days) });
  const suggestions = useQuery({
    queryKey: ['message-costs', 'suggestions', days],
    queryFn: () => messageCostsApi.suggestions(days),
  });
  const sessions = useQuery({ queryKey: ['sessions', 'list'], queryFn: () => sessionApi.list() });
  const cloud = (sessions.data ?? []).filter(s => s.engineType === 'cloud-api');
  // Meta bills the whole account: ask through a number that is connected now, else the first one.
  const billNumber = cloud.find(c => c.engineLoaded) ?? cloud[0];
  const bill = useQuery({
    queryKey: ['message-costs', 'meta-bill', billNumber?.id, days],
    queryFn: () => messageCostsApi.metaBill(billNumber!.id, days),
    enabled: Boolean(billNumber),
  });
  const saveBudget = useMutation({
    mutationFn: (value: number | null) => messageCostsApi.saveSettings(value),
    onSuccess: () => {
      setBudgetDraft(null);
      void queryClient.invalidateQueries({ queryKey: ['message-costs'] });
      toast.success(mt('Budget saved'), mt('You get a notification when spending passes 80%.'));
    },
    onError: (e: Error) => toast.error(mt('Could not save the budget'), e.message),
  });

  const s = summary.data;
  const budget = s?.budget.monthlyBudgetInr || null; // 0 means no budget here, as for the alert
  const usedPct = budget ? Math.min(100, Math.round(((s?.budget.monthSpendInr ?? 0) / budget) * 100)) : 0;

  return (
    <div className="message-costs-page">
      <PageHeader
        title={mt('Message Costs')}
        subtitle={mt('What your WhatsApp messages cost, where the money goes, and how to spend less.')}
        icon={<IndianRupee size={24} />}
        actions={
          <div className="mc-periods" role="group" aria-label={mt('Period')}>
            {PERIODS.map(p => (
              <button key={p} type="button" aria-pressed={days === p} className={days === p ? 'is-active' : ''} onClick={() => setDays(p)}>
                {mt('{{n}} days', { n: p })}
              </button>
            ))}
          </div>
        }
      />

      {summary.isLoading ? (
        <div className="mc-state">{mt('Loading…')}</div>
      ) : summary.isError || !s ? (
        <div className="mc-state mc-error">
          {mt('Could not load costs.')} {summary.error?.message}
        </div>
      ) : (
        <>
          <section className="mc-kpis" aria-label={mt('Totals')}>
            <Kpi
              label={mt('Spent in {{n}} days', { n: days })}
              value={inr(s.totals.inr)}
              hint={s.pricing === 'wallet' ? mt('What your wallet was charged') : mt("Estimated from Meta's price per message")}
            />
            <Kpi
              label={mt('Messages')}
              value={s.totals.messages.toLocaleString('en-IN')}
              hint={mt('Sent from official (Cloud API) numbers')}
            />
            <Kpi label={mt('Paid')} value={s.totals.paid.toLocaleString('en-IN')} />
            <Kpi
              label={mt('Free')}
              value={s.totals.free.toLocaleString('en-IN')}
              hint={mt('Replies within 24 hours and other free messages')}
            />
          </section>

          <section className="mc-card" aria-labelledby="mc-budget">
            <h2 id="mc-budget" className="mc-title">
              <Wallet size={17} /> {mt('This month')}
            </h2>
            <div className="mc-budget-row">
              <strong>{inr(s.budget.monthSpendInr)}</strong>
              <span className="mc-muted">
                {budget ? mt('of {{amount}} budget', { amount: inr(budget) }) : mt('no budget set')}
              </span>
            </div>
            {budget !== null && (
              <div className="mc-bar" role="progressbar" aria-label={mt('Budget used this month')} aria-valuenow={usedPct} aria-valuemin={0} aria-valuemax={100}>
                <span className={usedPct >= 80 ? 'is-warn' : ''} style={{ width: `${usedPct}%` }} />
              </div>
            )}
            {canSetBudget && (
              <div className="mc-budget-edit">
                <label htmlFor="mc-budget-input">{mt('Monthly budget (₹)')}</label>
                <input
                  id="mc-budget-input"
                  type="number"
                  min={0}
                  placeholder={mt('e.g. 2000')}
                  value={budgetDraft ?? (budget ?? '')}
                  onChange={e => setBudgetDraft(e.target.value)}
                />
                <button
                  className="btn btn-primary"
                  disabled={budgetDraft === null || saveBudget.isPending}
                  onClick={() => saveBudget.mutate(budgetDraft === '' || budgetDraft === null ? null : Number(budgetDraft))}
                >
                  {mt('Save')}
                </button>
              </div>
            )}
          </section>

          {suggestions.isError ? (
            <LoadError
              message={`${mt('Could not load the saving tips.')} ${suggestions.error.message}`}
              onRetry={() => void suggestions.refetch()}
            />
          ) : (
            <Suggestions items={suggestions.data ?? []} loading={suggestions.isLoading} />
          )}

          <div className="mc-grid">
            <section className="mc-card" aria-labelledby="mc-cat">
              <h2 id="mc-cat" className="mc-title">
                {mt('By type')}
              </h2>
              {s.byCategory.length === 0 ? (
                <p className="mc-muted">{mt('No messages from an official number in this period yet.')}</p>
              ) : (
                <table className="mc-table">
                  <thead>
                    <tr>
                      <th>{mt('Type')}</th>
                      <th>{mt('Messages')}</th>
                      <th>{mt('Free')}</th>
                      <th>{mt('Cost')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.byCategory.map(c => (
                      <tr key={c.category}>
                        <td>{category(mt, c.category)}</td>
                        <td>{c.messages}</td>
                        <td>{c.free}</td>
                        <td>{inr(c.inr)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="mc-card" aria-labelledby="mc-day">
              <h2 id="mc-day" className="mc-title">
                {mt('Per day')}
              </h2>
              {s.byDay.length === 0 ? (
                <p className="mc-muted">{mt('Nothing to show yet.')}</p>
              ) : (
                <div className="mc-chart">
                  <ResponsiveContainer width="100%" height={220}>
                    <BarChart data={s.byDay}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="date" tickFormatter={d => String(d).slice(5)} fontSize={11} />
                      <YAxis fontSize={11} width={40} />
                      <Tooltip formatter={v => inr(Number(v))} />
                      <Bar dataKey="inr" name="inr" fill="var(--primary, #22c55e)" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </section>
          </div>

          <section className="mc-card" aria-labelledby="mc-camp">
            <h2 id="mc-camp" className="mc-title">
              {mt('Campaigns')}
            </h2>
            {s.campaigns.length === 0 ? (
              <p className="mc-muted">
                {mt('Campaigns sent from an official number show up here with their cost and replies.')}
              </p>
            ) : (
              <div className="mc-scroll">
                <table className="mc-table">
                  <thead>
                    <tr>
                      <th>{mt('Campaign')}</th>
                      <th>{mt('Sent')}</th>
                      <th>{mt('Delivered')}</th>
                      <th>{mt('Failed')}</th>
                      <th>{mt('Replies')}</th>
                      <th>{mt('Cost')}</th>
                      <th>{mt('Cost per reply')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.campaigns.map(c => (
                      <tr key={c.id}>
                        <td>{c.name}</td>
                        <td>{c.messages}</td>
                        <td>{c.delivered}</td>
                        <td>{c.failed}</td>
                        <td>{c.replies}</td>
                        <td>{inr(c.inr)}</td>
                        <td>{c.costPerReply === null ? '—' : inr(c.costPerReply)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="mc-card" aria-labelledby="mc-bill">
            <h2 id="mc-bill" className="mc-title">
              <Receipt size={17} /> {mt("Meta's own bill")}
            </h2>
            {!cloud.length ? (
              <p className="mc-muted">{mt("Connect an official (Cloud API) number to see Meta's bill.")}</p>
            ) : bill.isLoading ? (
              <p className="mc-muted">{mt('Asking Meta…')}</p>
            ) : !bill.data?.available ? (
              <p className="mc-muted">
                {bill.isError
                  ? `${mt('Could not ask Meta:')} ${bill.error.message}`
                  : bill.data?.reason
                    ? mt(bill.data.reason) // the server's two fixed reasons are in the catalog; others stay as sent
                    : mt('Not available.')}
              </p>
            ) : (
              <>
                <p>
                  <strong>{(bill.data.totalCost ?? 0).toFixed(2)}</strong>{' '}
                  {mt('for {{n}} messages', { n: bill.data.totalVolume ?? 0 })}{' '}
                  <span className="mc-muted">
                    {mt(
                      "(for the whole Meta account of {{number}}, in its currency; Meta updates this a few hours late)",
                      { number: billNumber?.name ?? '' },
                    )}
                  </span>
                </p>
                <table className="mc-table">
                  <tbody>
                    {(bill.data.rows ?? []).map(r => (
                      <tr key={`${r.category}|${r.type}`}>
                        <td>{category(mt, r.category.toLowerCase())}</td>
                        <td className="mc-muted">{r.type.toLowerCase().replace(/_/g, ' ')}</td>
                        <td>{r.volume}</td>
                        <td>{r.cost.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </section>

          <p className="mc-muted mc-note">
            {s.pricing === 'wallet'
              ? mt(
                  "Costs above are what your wallet was charged for each delivered message. Saving tips use Meta's India rates: Marketing about ₹0.86, Utility about ₹0.115 a message, replies about ₹0.115 after the first 1,000 a month.",
                )
              : mt(
                  "Costs above are estimates from Meta's India rates: Marketing about ₹0.86, Utility about ₹0.115 a message, replies about ₹0.115 after the first 1,000 a month, and the type Meta reports for each message.",
                )}{' '}
            {mt("Only messages sent after this page was set up are counted. Meta's own bill is the final word.")}
          </p>
        </>
      )}
    </div>
  );
}

function Kpi({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="mc-kpi" title={hint}>
      <span className="mc-muted">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function Suggestions({ items, loading }: { items: CostSuggestion[]; loading: boolean }) {
  const toast = useToast();
  const mt = useMt();
  return (
    <section className="mc-card mc-tips" aria-labelledby="mc-tips">
      <h2 id="mc-tips" className="mc-title">
        <Lightbulb size={17} /> {mt('How to spend less')}
      </h2>
      {loading ? (
        <p className="mc-muted">{mt('Looking for savings…')}</p>
      ) : items.length === 0 ? (
        <p className="mc-muted">
          {mt('Nothing to fix right now. Suggestions appear here once you send paid messages.')}
        </p>
      ) : (
        <ul className="mc-tip-list">
          {items.filter(t => t.savingInr > 0).length > 1 && (
            <li className="mc-muted">{mt('Savings can overlap: one message may count in more than one tip.')}</li>
          )}
          {items.map(t => (
            <li key={t.id} className="mc-tip">
              <div className="mc-tip-head">
                <strong>{tipText(mt, t).title}</strong>
                {t.savingInr > 0 && (
                  <span className="mc-save">{mt('save about {{amount}}', { amount: inr(t.savingInr) })}</span>
                )}
              </div>
              <p className="mc-muted">{tipText(mt, t).detail}</p>
              {t.numbers?.length ? (
                <button
                  className="btn btn-secondary"
                  onClick={() =>
                    void copyToClipboard(t.numbers!.join('\n')).then(() =>
                      toast.success(mt('Copied'), mt('{{n}} numbers copied', { n: t.numbers!.length })),
                    )
                  }
                >
                  <Copy size={14} /> {mt('Copy {{n}} numbers', { n: t.numbers.length })}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
