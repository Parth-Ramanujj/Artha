import { plainMt, type Mt } from '../../i18n/plainMt.ts';
import type { AdCampaign } from '../../types/metaAds';

type Money = (n: number) => string;

/** From this many times the old budget, the question warns about a typing mistake. */
const BIG_JUMP = 3;
/** Same limit as the API. */
const MAX_DAILY_BUDGET = 10_000_000;

/** Reads a typed amount such as "1,500" or "500.50". Null for anything that is not a plain amount the API accepts. */
export function parseBudget(text: string): number | null {
  const clean = text.trim();
  // Commas only as thousands marks (1,50,000 or 150,000), so "5,50" is refused instead of becoming 550.
  if (!/^(\d+|\d{1,3}(,\d{2,3})*,\d{3})(\.\d{1,2})?$/.test(clean)) return null;
  const value = Number(clean.replace(/,/g, ''));
  return value >= 1 && value <= MAX_DAILY_BUDGET ? value : null;
}

export function budgetQuestion(name: string, from: number, to: number, money: Money, mt: Mt = plainMt): string {
  const question = mt('Change the daily budget of "{{name}}" from {{from}} to {{to}}?', {
    name,
    from: money(from),
    to: money(to),
  });
  if (from <= 0 || to < from * BIG_JUMP) return question;
  const times = Math.round((to / from) * 10) / 10;
  const warning = mt(
    'WARNING: this is {{times}} times the budget you have now. Check that you did not type an extra zero.',
    { times },
  );
  return `${question}\n\n${warning}`;
}

/** Says what starting will cost, also when the budget is a total or sits on the ad sets. */
export function startQuestion(
  c: Pick<AdCampaign, 'name' | 'dailyBudget' | 'lifetimeBudget'>,
  money: Money,
  mt: Mt = plainMt,
): string {
  const cost =
    c.dailyBudget !== null
      ? mt('Meta will begin spending about {{amount}} per day.', { amount: money(c.dailyBudget) })
      : c.lifetimeBudget !== null
        ? mt('Meta will begin spending, up to {{amount}} in total.', { amount: money(c.lifetimeBudget) })
        : mt(
            'Meta will begin spending. The budget of this campaign is set on its ad sets, so check the amount in Meta Ads Manager first.',
          );
  return `${mt('Start "{{name}}"?', { name: c.name })} ${cost}`;
}
