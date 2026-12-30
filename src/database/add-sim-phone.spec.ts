import { DataSource } from 'typeorm';
import { AddSimPhone1794500000000 } from './migrations/1794500000000-AddSimPhone';
import { AddSimCalling1794510000000 } from './migrations/1794510000000-AddSimCalling';
import { AddSimPhoneApiKey1794520000000 } from './migrations/1794520000000-AddSimPhoneApiKey';
import { AddSimPhoneFee1794530000000 } from './migrations/1794530000000-AddSimPhoneFee';
import { AddSimIncomingAnswer1794540000000 } from './migrations/1794540000000-AddSimIncomingAnswer';
import { SimCall } from '../modules/sim-phone/entities/sim-call.entity';
import { SimMessage } from '../modules/sim-phone/entities/sim-message.entity';
import { SimPhone } from '../modules/sim-phone/entities/sim-phone.entity';

describe('AddSimPhone migration', () => {
  it('creates tables the entities can read and write, and drops them on down', async () => {
    const ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SimPhone, SimCall, SimMessage],
    }).initialize();
    const qr = ds.createQueryRunner();
    await new AddSimPhone1794500000000().up(qr);
    await new AddSimPhone1794500000000().up(qr); // idempotent
    for (const table of ['voice_agents', 'ai_calls']) await qr.query(`CREATE TABLE ${table} (id varchar)`);
    await new AddSimCalling1794510000000().up(qr); // the entities are of today, with its column
    await new AddSimPhoneApiKey1794520000000().up(qr);
    await new AddSimPhoneApiKey1794520000000().up(qr); // idempotent
    await qr.query(`CREATE TABLE wallet_settings (id varchar PRIMARY KEY, ratesPaise text)`);
    await qr.query(`INSERT INTO wallet_settings (id) VALUES ('default')`);
    await new AddSimPhoneFee1794530000000().up(qr);
    await new AddSimPhoneFee1794530000000().up(qr); // idempotent
    await new AddSimIncomingAnswer1794540000000().up(qr);
    await new AddSimIncomingAnswer1794540000000().up(qr); // idempotent
    await qr.query(`INSERT INTO voice_agents (id) VALUES ('a1')`);
    expect(
      await qr.query(`SELECT incomingMode, incomingAfterSeconds, incomingHours, incomingGreeting FROM voice_agents`),
    ).toEqual([{ incomingMode: 'off', incomingAfterSeconds: 20, incomingHours: 'always', incomingGreeting: null }]);
    expect(await qr.query(`SELECT simPhoneMonthPaise FROM wallet_settings`)).toEqual([{ simPhoneMonthPaise: 0 }]);

    const phone = await ds
      .getRepository(SimPhone)
      .save({ businessId: 'b', name: 'Shop phone', sims: [{ slot: 0, label: 'Jio' }], tokenHash: 'h' });
    const back = await ds.getRepository(SimPhone).findOneByOrFail({ id: phone.id });
    expect(back.sims).toEqual([{ slot: 0, label: 'Jio' }]);
    expect(back.tokenHash).toBeUndefined();

    const startedAt = new Date('2026-12-29T10:00:00.000Z');
    const call = {
      businessId: 'b',
      phoneId: phone.id,
      direction: 'in',
      number: '',
      status: 'ringing',
      startedAt,
    } as const;
    const saved = await ds.getRepository(SimCall).save({ ...call, deviceCallId: 'c1' });
    expect(await ds.getRepository(SimCall).findOneByOrFail({ id: saved.id })).toMatchObject({
      startedAt,
      durationSeconds: 0,
    });
    // One row per call of a phone, but any number of calls the phone has not reported yet.
    await expect(ds.getRepository(SimCall).save({ ...call, deviceCallId: 'c1' })).rejects.toThrow(/UNIQUE/);
    await ds.getRepository(SimCall).save([{ ...call }, { ...call }]);

    await ds
      .getRepository(SimMessage)
      .save({ businessId: 'b', phoneId: phone.id, number: '+919876543210', body: 'Hi', status: 'requested' });
    expect(await ds.getRepository(SimMessage).count()).toBe(1);

    expect((await ds.getRepository(SimPhone).findOneByOrFail({ id: phone.id })).paidUntil).toBeNull();
    await new AddSimIncomingAnswer1794540000000().down(qr);
    expect(await qr.hasColumn('voice_agents', 'incomingMode')).toBe(false);
    await new AddSimPhoneFee1794530000000().down(qr);
    expect(await qr.hasColumn('sim_phones', 'paidUntil')).toBe(false);
    expect(await qr.hasColumn('wallet_settings', 'simPhoneMonthPaise')).toBe(false);
    await new AddSimPhoneApiKey1794520000000().down(qr);
    expect(await qr.hasColumn('sim_phones', 'apiKeyId')).toBe(false);
    await new AddSimPhone1794500000000().down(qr);
    for (const table of ['sim_phones', 'sim_calls', 'sim_messages']) expect(await qr.hasTable(table)).toBe(false);
    await ds.destroy();
  });
});
