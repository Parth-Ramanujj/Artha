import { DataSource } from 'typeorm';
import { ShutdownService } from '../../common/services/shutdown.service';
import { DbSwitchService, WATCH_FAILURES_BEFORE_RESTART } from './db-switch.service';

describe('DbSwitchService.watchRender', () => {
  const make = (query: jest.Mock) => {
    const shutdown = jest.fn();
    const svc = new DbSwitchService(
      { query } as unknown as DataSource,
      {} as DataSource,
      { shutdown } as unknown as ShutdownService,
    );
    return { svc, shutdown };
  };

  beforeEach(() => delete process.env.DB_SWITCH_ACTIVE);

  it('restarts after repeated failed pings so boot can fail over to Supabase', async () => {
    const { svc, shutdown } = make(jest.fn().mockRejectedValue(new Error('ECONNREFUSED')));
    for (let i = 0; i < WATCH_FAILURES_BEFORE_RESTART - 1; i++) await svc.watchRender();
    expect(shutdown).not.toHaveBeenCalled();
    await svc.watchRender();
    expect(shutdown).toHaveBeenCalledTimes(1);
  });

  it('a good ping resets the count', async () => {
    const query = jest.fn().mockRejectedValueOnce(new Error('x')).mockRejectedValueOnce(new Error('x'));
    query.mockResolvedValue([{ '?column?': 1 }]);
    const { svc, shutdown } = make(query);
    for (let i = 0; i < WATCH_FAILURES_BEFORE_RESTART + 2; i++) await svc.watchRender();
    expect(shutdown).not.toHaveBeenCalled();
  });

  it('does nothing once running on Supabase', async () => {
    process.env.DB_SWITCH_ACTIVE = 'supabase';
    const query = jest.fn();
    const { svc } = make(query);
    await svc.watchRender();
    expect(query).not.toHaveBeenCalled();
  });
});
