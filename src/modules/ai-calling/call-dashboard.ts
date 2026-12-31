import { AiCallOutcome } from './entities/ai-call.entity';

export const DASHBOARD_DAYS = [1, 7, 30] as const;
export type DashboardDays = (typeof DASHBOARD_DAYS)[number];
/** Days are counted in Indian time, like calling hours. */
const ZONE = 'Asia/Kolkata';

export interface DashboardCallRow {
  createdAt: Date;
  answeredAt: Date | null;
  durationSeconds: number;
  isVerifiedLead: boolean;
  leadTemperature: string | null;
  outcome: AiCallOutcome | null;
}

export interface CallDashboard {
  days: DashboardDays;
  /** First moment counted: midnight (Indian time) `days - 1` days before today. */
  from: string;
  totals: {
    calls: number;
    connected: number;
    verified: number;
    hot: number;
    talkSeconds: number;
    avgTalkSeconds: number;
    /** connected / calls, 0..1 (0 when there were no calls). */
    connectRate: number;
    /** verified / connected, 0..1. */
    verifyRate: number;
  };
  outcomes: Record<AiCallOutcome, number>;
  /** One entry per day, oldest first, including days without calls. */
  daily: Array<{ date: string; calls: number; connected: number; verified: number }>;
}

const dayOf = (at: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

/** Midnight in Indian time (UTC+05:30, no daylight saving) `days - 1` days before `now`'s day. */
export function dashboardStart(days: DashboardDays, now: Date): Date {
  const [y, m, d] = dayOf(now).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - (days - 1)) - 330 * 60_000);
}

export function summarizeCalls(rows: DashboardCallRow[], days: DashboardDays, now: Date): CallDashboard {
  const from = dashboardStart(days, now);
  const daily = new Map<string, { date: string; calls: number; connected: number; verified: number }>();
  for (let i = 0; i < days; i++) {
    const date = dayOf(new Date(from.getTime() + (i * 24 + 12) * 3_600_000));
    daily.set(date, { date, calls: 0, connected: 0, verified: 0 });
  }
  const outcomes = Object.fromEntries(Object.values(AiCallOutcome).map(o => [o, 0])) as Record<AiCallOutcome, number>;
  let connected = 0;
  let verified = 0;
  let hot = 0;
  let talkSeconds = 0;
  for (const row of rows) {
    const day = daily.get(dayOf(row.createdAt));
    if (day) day.calls++;
    if (row.answeredAt) {
      connected++;
      talkSeconds += row.durationSeconds || 0;
      if (day) day.connected++;
    }
    if (row.isVerifiedLead) {
      verified++;
      if (day) day.verified++;
    }
    if (row.leadTemperature === 'hot') hot++;
    if (row.outcome && row.outcome in outcomes) outcomes[row.outcome]++;
  }
  const calls = rows.length;
  return {
    days,
    from: from.toISOString(),
    totals: {
      calls,
      connected,
      verified,
      hot,
      talkSeconds,
      avgTalkSeconds: connected ? Math.round(talkSeconds / connected) : 0,
      connectRate: calls ? connected / calls : 0,
      verifyRate: connected ? verified / connected : 0,
    },
    outcomes,
    daily: [...daily.values()],
  };
}
