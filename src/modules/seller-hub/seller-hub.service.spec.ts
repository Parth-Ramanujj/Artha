import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DataSource } from 'typeorm';
import type { AuditService } from '../audit/audit.service';
import { CreatePlatformDto, SaveChannelDto, SavePlatformDto } from './dto/seller-hub.dto';
import { SellerChannel } from './entities/seller-channel.entity';
import { SellerPlatform } from './entities/seller-platform.entity';
import { SellerHubService } from './seller-hub.service';
import { SEED_PLATFORMS } from './seller-platforms';

const saveCliq: SavePlatformDto = {
  name: ' Tata Cliq ',
  category: 'fashion',
  needsApproval: true,
  modes: ['manual'],
  capabilities: [],
  apiNote: ' None found ',
  requirements: [{ key: 'gstin', need: 'must' }],
  feeNotes: ' By agreement ',
  feeRules: [],
  gstOnFeesPct: 18,
  listingRules: {},
  imageRules: {},
  dispatchSlaHours: 48,
  signupUrl: 'https://www.tatacliq.com',
  panelUrl: null,
  feeSourceUrl: null,
  docsSourceUrl: null,
  lastVerifiedAt: '2026-12-29',
  isActive: true,
};
const cliq: CreatePlatformDto = { id: 'tata-cliq', ...saveCliq };
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const open = (synchronize: boolean) =>
  new DataSource({
    type: 'better-sqlite3',
    database: ':memory:',
    entities: [SellerPlatform, SellerChannel],
    synchronize,
  }).initialize();
const logInfo = jest.fn();
const serviceOn = (ds: DataSource) =>
  new SellerHubService(ds.getRepository(SellerPlatform), ds.getRepository(SellerChannel), {
    logInfo,
  } as unknown as AuditService);

describe('SellerHubService', () => {
  let ds: DataSource;
  let service: SellerHubService;

  beforeEach(async () => {
    logInfo.mockClear();
    ds = await open(true);
    service = serviceOn(ds);
  });

  afterEach(() => ds.destroy());

  describe('marketplace list', () => {
    it('fills an empty table in order, and never again, so an edit survives a restart', async () => {
      await service.seedPlatforms();
      const seeded = await service.listPlatforms(false);
      expect(seeded.map(p => p.id)).toEqual(SEED_PLATFORMS.map(p => p.id));
      expect(seeded.map(p => p.sortOrder)).toEqual(SEED_PLATFORMS.map((_, i) => (i + 1) * 10));
      expect(seeded[0]).toMatchObject({ ...SEED_PLATFORMS[0], isActive: true });

      await service.updatePlatform('meesho', { ...saveCliq, name: 'Meesho (edited)' });
      await ds.getRepository(SellerPlatform).delete({ id: 'etsy' });
      await service.seedPlatforms();

      const after = await service.listPlatforms(true);
      expect(after).toHaveLength(13);
      expect(after.find(p => p.id === 'meesho')?.name).toBe('Meesho (edited)');
    });

    it('does not stop the server when the table is missing', async () => {
      const empty = await open(false);
      // Not toThrow: the raw SQLite error is no Error to Jest once another spec of this worker loaded the driver.
      await expect(serviceOn(empty).seedPlatforms()).rejects.toMatchObject({
        message: expect.stringContaining('no such table') as string,
      });
      await expect(serviceOn(empty).onModuleInit()).resolves.toBeUndefined();
      await empty.destroy();
    });

    it('fills the table when the server starts', async () => {
      await service.onModuleInit();
      expect(await service.listPlatforms(false)).toHaveLength(14);
    });

    it('leaves hidden marketplaces out unless they are asked for', async () => {
      await service.createPlatform(cliq);
      await service.createPlatform({ ...cliq, id: 'hidden-one', isActive: false });
      expect((await service.listPlatforms(false)).map(p => p.id)).toEqual(['tata-cliq']);
      expect((await service.listPlatforms(true)).map(p => p.id)).toEqual(['tata-cliq', 'hidden-one']);
    });

    it('adds a marketplace at the end with trimmed texts, and refuses an id in use', async () => {
      await service.seedPlatforms();
      expect(await service.createPlatform(cliq)).toMatchObject({
        id: 'tata-cliq',
        name: 'Tata Cliq',
        apiNote: 'None found',
        feeNotes: 'By agreement',
        requirements: [{ key: 'gstin', need: 'must' }],
        panelUrl: null,
        sortOrder: 150,
      });
      await expect(service.createPlatform({ ...cliq, name: 'Another' })).rejects.toThrow(
        new ConflictException('A marketplace with this id already exists'),
      );
      expect((await service.listPlatforms(true)).filter(p => p.id === 'tata-cliq').map(p => p.name)).toEqual([
        'Tata Cliq',
      ]);
    });

    it('logs a new and a changed marketplace with the values', async () => {
      await service.createPlatform(cliq);
      expect(logInfo.mock.calls).toEqual([
        [
          'seller_data_changed',
          {
            metadata: {
              record: 'marketplace',
              id: 'tata-cliq',
              before: null,
              after: expect.objectContaining({
                name: 'Tata Cliq',
                feeNotes: 'By agreement',
                isActive: true,
              }) as unknown,
            },
          },
        ],
      ]);
      logInfo.mockClear();
      await service.updatePlatform('tata-cliq', { ...saveCliq, feeNotes: '5%', isActive: false });
      expect(logInfo.mock.calls).toEqual([
        [
          'seller_data_changed',
          {
            metadata: {
              record: 'marketplace',
              id: 'tata-cliq',
              before: { feeNotes: 'By agreement', isActive: true },
              after: { feeNotes: '5%', isActive: false },
            },
          },
        ],
      ]);
    });

    it('changes every field of a marketplace but its id and place, and refuses an unknown id', async () => {
      await service.seedPlatforms();
      const next: SavePlatformDto = {
        name: 'Meesho 2',
        category: 'quick',
        needsApproval: true,
        modes: ['file', 'api'],
        capabilities: ['updatePrice'],
        apiNote: 'New note',
        requirements: [{ key: 'pan', need: 'if', note: 'Sometimes' }],
        feeNotes: 'New fees',
        feeRules: [{ kind: 'shipping', value: 4500, zone: 'local', category: null, note: null }],
        gstOnFeesPct: 5,
        listingRules: { titleMax: 90, eanRequired: true },
        imageRules: { aspect: '1:1' },
        dispatchSlaHours: 24,
        signupUrl: null,
        panelUrl: 'https://example.com/panel',
        feeSourceUrl: null,
        docsSourceUrl: 'https://example.com/docs',
        lastVerifiedAt: '2026-12-01',
        isActive: false,
      };
      // Tracker rows point to the id, so a change must never rename it.
      await service.updatePlatform('meesho', { ...next, id: 'renamed', sortOrder: 999 } as SavePlatformDto);

      const all = await service.listPlatforms(true);
      expect(all).toHaveLength(14);
      expect(all.find(p => p.id === 'meesho')).toMatchObject({ ...next, sortOrder: 30 });
      await expect(service.updatePlatform('nope', next)).rejects.toThrow(
        new NotFoundException('Marketplace not found'),
      );
    });

    it.each<[string, Partial<SavePlatformDto>, string]>([
      [
        'the same paper twice',
        {
          requirements: [
            { key: 'gstin', need: 'must' },
            { key: 'gstin', need: 'if', note: 'x' },
          ],
        },
        'A document is in the list twice',
      ],
      [
        'another paper without a name',
        { requirements: [{ key: 'other', need: 'must', note: '  ' }] },
        'Write the name of the paper in the note',
      ],
      ['a checked date in the future', { lastVerifiedAt: day(2) }, 'The checked date is in the future'],
    ])('refuses %s', async (_name, change, message) => {
      await service.seedPlatforms();
      await expect(service.createPlatform({ ...cliq, ...change })).rejects.toThrow(new BadRequestException(message));
      await expect(service.updatePlatform('meesho', { ...saveCliq, ...change })).rejects.toThrow(
        new BadRequestException(message),
      );
      expect((await service.listPlatforms(true)).find(p => p.id === 'meesho')?.name).toBe('Meesho');
    });

    it('accepts two other papers with names, and a check dated tomorrow in UTC', async () => {
      const requirements: CreatePlatformDto['requirements'] = [
        { key: 'other', need: 'must', note: 'Trade licence' },
        { key: 'other', need: 'if', note: 'Drug licence' },
      ];
      const saved = await service.createPlatform({ ...cliq, requirements, lastVerifiedAt: day(1) });
      expect(saved.requirements).toEqual(requirements);
    });
  });

  describe('tracker', () => {
    beforeEach(() => service.seedPlatforms());

    it("keeps each business's application apart", async () => {
      const a = await service.saveChannel('biz-a', 'meesho', { status: 'applied', notes: 'A' });
      expect(await service.listChannels('biz-b')).toEqual([]);

      const b = await service.saveChannel('biz-b', 'meesho', { status: 'live', notes: 'B' });
      expect(b.id).not.toBe(a.id);
      expect(await service.listChannels('biz-a')).toEqual([a]);
      expect(await service.listChannels('biz-b')).toEqual([b]);
    });

    it('starts as not started, and a later save changes only what was sent', async () => {
      const first = await service.saveChannel('biz-a', 'meesho', {
        appliedOn: '2026-12-29',
        sellerId: ' S-1 ',
        contact: 'Asha',
        notes: 'First',
      });
      expect(first).toMatchObject({ status: 'not_started', appliedOn: '2026-12-29', sellerId: 'S-1' });

      await service.saveChannel('biz-a', 'meesho', { status: 'applied' });
      const [row, ...others] = await service.listChannels('biz-a');
      expect(others).toEqual([]);
      expect(row).toMatchObject({
        id: first.id,
        status: 'applied',
        appliedOn: '2026-12-29',
        sellerId: 'S-1',
        contact: 'Asha',
        notes: 'First',
      });
    });

    it('logs the old and the new value of what changed, without the contact and the notes', async () => {
      await service.saveChannel('biz-a', 'meesho', { status: 'applied', sellerId: 'SELLER-0042', contact: 'Ravi' });
      await service.saveChannel('biz-a', 'meesho', { status: 'live', contact: 'Ravi', notes: 'Call 9876543210' });
      await service.saveChannel('biz-a', 'meesho', { status: 'live' }); // no change, no entry
      const entry = (before: object | null, after: object) => [
        'seller_data_changed',
        { businessId: 'biz-a', metadata: { record: 'application', id: 'meesho', before, after } },
      ];
      expect(logInfo.mock.calls).toEqual([
        entry(null, { status: 'applied', sellerId: '••••0042', contact: '••••' }),
        entry({ status: 'applied', notes: null }, { status: 'live', notes: '••••' }),
      ]);
      await service.saveChannel('biz-a', 'meesho', { panelUrl: 'https://panel.example/SELLER-0042' });
      expect(logInfo.mock.calls[2]).toEqual(entry({ panelUrl: null }, { panelUrl: '••••' }));
    });

    it('clears a text with null or an empty text, and the date with null', async () => {
      await service.saveChannel('biz-a', 'meesho', {
        status: 'applied',
        appliedOn: '2026-12-29',
        sellerId: 'S-1',
        contact: 'Asha',
        notes: 'First',
      });
      await service.saveChannel('biz-a', 'meesho', { appliedOn: null, sellerId: null, contact: '', notes: '  ' });
      expect((await service.listChannels('biz-a'))[0]).toMatchObject({
        status: 'applied',
        appliedOn: null,
        sellerId: null,
        contact: null,
        notes: null,
      });
    });

    it('keeps a seller panel address of each business, and clears it with null', async () => {
      const panelUrl = 'https://panel.example/shop-a';
      expect(await service.saveChannel('biz-a', 'meesho', { panelUrl })).toMatchObject({ panelUrl });
      await service.saveChannel('biz-b', 'meesho', { status: 'applied' });
      await service.saveChannel('biz-a', 'meesho', { status: 'live' });
      expect(await service.listChannels('biz-a')).toMatchObject([{ status: 'live', panelUrl }]);
      expect(await service.listChannels('biz-b')).toMatchObject([{ panelUrl: null }]);
      expect(await service.saveChannel('biz-a', 'meesho', { panelUrl: null })).toMatchObject({ panelUrl: null });
    });

    it('refuses an unknown or hidden marketplace, but keeps one already tracked editable', async () => {
      const missing = new NotFoundException('Marketplace not found');
      await expect(service.saveChannel('biz-a', 'nope', { status: 'applied' })).rejects.toThrow(missing);

      await service.saveChannel('biz-a', 'meesho', { status: 'applied' });
      await service.updatePlatform('meesho', { ...saveCliq, isActive: false });

      await expect(service.saveChannel('biz-b', 'meesho', { status: 'applied' })).rejects.toThrow(missing);
      expect(await service.saveChannel('biz-a', 'meesho', { status: 'live' })).toMatchObject({ status: 'live' });
      expect(await service.listChannels('biz-b')).toEqual([]);
    });

    it('two first saves at the same time leave one row with both changes', async () => {
      const saved = await Promise.all([
        service.saveChannel('biz-a', 'meesho', { status: 'applied' }),
        service.saveChannel('biz-a', 'meesho', { notes: 'Second' }),
      ]);
      const rows = await service.listChannels('biz-a');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 'applied', notes: 'Second' });
      expect(saved.map(s => s.id)).toEqual([rows[0].id, rows[0].id]);
    });

    it('a save overtaken by another one keeps that change, and does not bring back an erased row', async () => {
      const repo = ds.getRepository(SellerChannel);
      const overtakenBy = (change: () => Promise<unknown>) =>
        jest.spyOn(repo, 'findOneBy').mockImplementationOnce(async where => {
          const row = await repo.findOneByOrFail(where);
          await change();
          return row;
        });
      await service.saveChannel('biz-a', 'meesho', { notes: 'First' });

      overtakenBy(() => repo.update({ businessId: 'biz-a' }, { status: 'applied' }));
      expect(await service.saveChannel('biz-a', 'meesho', { notes: 'Second' })).toMatchObject({
        status: 'applied',
        notes: 'Second',
      });

      overtakenBy(() => repo.clear());
      await expect(service.saveChannel('biz-a', 'meesho', { notes: 'Third' })).rejects.toThrow(NotFoundException);
      expect(await repo.count()).toBe(0);
    });
  });
});

describe('Seller Hub DTOs', () => {
  // The same options as the global pipe (src/config/app-validation.ts).
  const errorsOf = async (cls: new () => object, body: unknown) =>
    (
      await validate(plainToInstance(cls, body, { enableImplicitConversion: true }), {
        whitelist: true,
        forbidNonWhitelisted: true,
      })
    ).map(e => e.property);

  it('accepts a valid marketplace, also without a link', async () => {
    expect(await errorsOf(CreatePlatformDto, cliq)).toEqual([]);
    expect(await errorsOf(SavePlatformDto, { ...saveCliq, signupUrl: null })).toEqual([]);
  });

  it('accepts every seeded marketplace, so each can be edited and saved again', async () => {
    for (const p of SEED_PLATFORMS) {
      expect([p.id, await errorsOf(CreatePlatformDto, { ...p, isActive: true })]).toEqual([p.id, []]);
    }
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['a script link', { signupUrl: 'javascript:alert(1)' }, 'signupUrl'],
    ['an http link', { panelUrl: 'http://example.com' }, 'panelUrl'],
    ['a missing link', { feeSourceUrl: undefined }, 'feeSourceUrl'],
    ['the 31st of February', { lastVerifiedAt: '2026-02-31' }, 'lastVerifiedAt'],
    ['an unknown paper', { requirements: [{ key: 'aadhaar', need: 'must' }] }, 'requirements'],
    ['an empty paper', { requirements: [null] }, 'requirements'],
    ['an unknown group', { category: 'food' }, 'category'],
    ['an unknown capability', { capabilities: ['deleteAll'] }, 'capabilities'],
    ['a name of spaces', { name: '   ' }, 'name'],
    ['a yes that is no yes', { isActive: 'yes' }, 'isActive'],
    ['a field it does not know', { sortOrder: 1 }, 'sortOrder'],
    ['an id in the body of a change', { id: 'renamed' }, 'id'],
  ])('refuses a marketplace with %s', async (_name, change, property) => {
    expect(await errorsOf(SavePlatformDto, { ...saveCliq, ...change })).toEqual([property]);
  });

  it('refuses an id that does not fit in an address', async () => {
    expect(await errorsOf(CreatePlatformDto, { ...cliq, id: 'Tata Cliq' })).toEqual(['id']);
  });

  it.each(['direct', 'shopify'])('refuses the id %s, which orders without a marketplace have', async id => {
    expect(await errorsOf(CreatePlatformDto, { ...cliq, id })).toEqual(['id']);
  });

  it('accepts a tracker change, an empty one and a cleared date', async () => {
    expect(await errorsOf(SaveChannelDto, { status: 'applied', appliedOn: '2026-12-29', notes: 'x' })).toEqual([]);
    expect(await errorsOf(SaveChannelDto, { panelUrl: 'https://panel.example/a?shop=1' })).toEqual([]);
    expect(await errorsOf(SaveChannelDto, { panelUrl: null })).toEqual([]);
    expect(await errorsOf(SaveChannelDto, {})).toEqual([]);
    expect(await errorsOf(SaveChannelDto, { appliedOn: null, sellerId: null, contact: null, notes: null })).toEqual([]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['an unknown status', { status: 'done' }, 'status'],
    ['no status', { status: null }, 'status'],
    ['an empty date', { appliedOn: '' }, 'appliedOn'],
    ['the 31st of February', { appliedOn: '2026-02-31' }, 'appliedOn'],
    ['an http panel', { panelUrl: 'http://panel.example' }, 'panelUrl'],
    ['a script as panel', { panelUrl: 'javascript:alert(1)' }, 'panelUrl'],
    ['a panel address over 500 letters', { panelUrl: `https://panel.example/${'x'.repeat(480)}` }, 'panelUrl'],
    ['a note that is too long', { notes: 'x'.repeat(2001) }, 'notes'],
    ['the business of someone else', { businessId: 'biz-b' }, 'businessId'],
  ])('refuses a tracker change with %s', async (_name, body, property) => {
    expect(await errorsOf(SaveChannelDto, body)).toEqual([property]);
  });
});
