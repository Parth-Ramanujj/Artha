import { AiCallOutcome } from './entities/ai-call.entity';
import { dashboardStart, summarizeCalls, type DashboardCallRow } from './call-dashboard';

const row = (at: string, over: Partial<DashboardCallRow> = {}): DashboardCallRow => ({
  createdAt: new Date(at),
  answeredAt: null,
  durationSeconds: 0,
  isVerifiedLead: false,
  leadTemperature: null,
  outcome: null,
  ...over,
});

describe('call dashboard summary', () => {
  // 2026-12-23 10:00 in India.
  const now = new Date('2026-12-23T04:30:00Z');

  it('starts at midnight Indian time, today for 1 day and 6 days earlier for 7', () => {
    expect(dashboardStart(1, now).toISOString()).toBe('2026-12-22T18:30:00.000Z');
    expect(dashboardStart(7, now).toISOString()).toBe('2026-12-16T18:30:00.000Z');
    // 01:00 in India is still the 23rd there, though it is the 22nd in UTC.
    expect(dashboardStart(1, new Date('2026-12-22T19:30:00Z')).toISOString()).toBe('2026-12-22T18:30:00.000Z');
  });

  it('counts calls, connected, verified, hot, talk time and outcomes, and fills every day', () => {
    const summary = summarizeCalls(
      [
        row('2026-12-23T03:00:00Z', {
          answeredAt: new Date('2026-12-23T03:00:10Z'),
          durationSeconds: 120,
          isVerifiedLead: true,
          leadTemperature: 'hot',
          outcome: AiCallOutcome.INTERESTED,
        }),
        row('2026-12-22T20:00:00Z', {
          answeredAt: new Date(),
          durationSeconds: 60,
          outcome: AiCallOutcome.NOT_INTERESTED,
        }),
        row('2026-12-21T05:00:00Z'),
        row('2026-12-21T06:00:00Z', { outcome: AiCallOutcome.NO_CONVERSATION }),
      ],
      7,
      now,
    );
    expect(summary.totals).toEqual({
      calls: 4,
      connected: 2,
      verified: 1,
      hot: 1,
      talkSeconds: 180,
      avgTalkSeconds: 90,
      connectRate: 0.5,
      verifyRate: 0.5,
    });
    expect(summary.outcomes).toMatchObject({ interested: 1, not_interested: 1, no_conversation: 1, callback: 0 });
    expect(summary.daily.map(d => d.date)).toEqual([
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
    ]);
    // 2026-12-22T20:00Z is 01:30 on the 23rd in India.
    expect(summary.daily.at(-1)).toEqual({ date: '2026-12-23', calls: 2, connected: 2, verified: 1 });
    expect(summary.daily.find(d => d.date === '2026-12-21')).toEqual({
      date: '2026-12-21',
      calls: 2,
      connected: 0,
      verified: 0,
    });
  });

  it('gives zero rates, not NaN, when there are no calls', () => {
    const empty = summarizeCalls([], 1, now);
    expect(empty.totals).toMatchObject({ calls: 0, connectRate: 0, verifyRate: 0, avgTalkSeconds: 0 });
    expect(empty.daily).toEqual([{ date: '2026-12-23', calls: 0, connected: 0, verified: 0 }]);
  });
});
