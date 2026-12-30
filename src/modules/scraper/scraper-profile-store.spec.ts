import { BadGatewayException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Response } from 'express';
import { DataSource, Repository } from 'typeorm';
import { REQUIRED_ROLE_KEY } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { ScrapeProfile, ScrapeProfileKey } from './entities/scrape-profile.entity';
import { BuiltProfile, emptyProfile, ProfileBrief, ProfileData } from './scraper-profile-data';
import { ScraperProfileService } from './scraper-profile.service';
import { assertMayUseProfiles, ScraperController } from './scraper.controller';
import type { ScraperService } from './scraper.service';

const site = (host: string) => ({
  key: `site:${host}`,
  kind: 'site' as const,
  url: `https://${host}`,
  title: host,
  pages: 1,
  readAt: '2026-12-29T00:00:00.000Z',
});
const BRIEF: ProfileBrief = {
  category: 'Insurance agency',
  sells: ['Life insurance', 'Health insurance'],
  buyers: ['Families'],
  places: ['Ahmedabad'],
  buyerInterests: ['Health insurance', 'Parenting'],
  alikeInterests: ['Small business'],
  from: ['https://ravi.in'],
  madeAt: '2026-12-30T10:00:00.000Z',
};
/** What a build of one website gives: the site as its only key and source, and one phone it shows. */
const built = (host: string, name: string, phone: string, over: Partial<ProfileData> = {}): BuiltProfile => ({
  name,
  keys: [`site:${host}`],
  data: {
    ...emptyProfile(),
    names: [{ value: name, from: `https://${host}` }],
    phones: [{ value: phone, from: `https://${host}` }],
    sources: [site(host)],
    ...over,
  },
});

describe('ScraperProfileService', () => {
  let ds: DataSource;
  let profiles: Repository<ScrapeProfile>;
  let keys: Repository<ScrapeProfileKey>;
  let service: ScraperProfileService;
  const startProfiles = jest.fn<
    Promise<unknown>,
    [string, unknown, (profile: BuiltProfile) => Promise<{ id: string }>]
  >();
  const profileBrief = jest.fn<Promise<ProfileBrief>, [string, unknown, AbortSignal]>();
  const signal = new AbortController().signal;

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [ScrapeProfile, ScrapeProfileKey],
      synchronize: true,
    }).initialize();
    profiles = ds.getRepository(ScrapeProfile);
    keys = ds.getRepository(ScrapeProfileKey);
    startProfiles.mockReset();
    profileBrief.mockReset();
    service = new ScraperProfileService(profiles, keys, { startProfiles, profileBrief } as unknown as ScraperService);
  });
  afterEach(() => ds.destroy());

  const csv = async (businessId: string, q?: string) => {
    let text = '';
    for await (const piece of service.export(businessId, q)) text += piece;
    return text.trimEnd().split('\n');
  };

  it('saves a new profile with its links, and finds it again by any of them', async () => {
    const first = await service.save('b', built('ravi.in', 'Ravi Insurance', '98250 11111'));
    expect(first).toEqual({ id: expect.any(String) as string, name: 'Ravi Insurance', merged: false });
    expect(await keys.findBy({ profileId: first.id })).toEqual([
      expect.objectContaining({ businessId: 'b', linkKey: 'site:ravi.in' }),
    ]);

    // Read again later, with one more link on the line and another phone on the site.
    const again = built('ravi.in', 'Ravi Insurance Services Pvt Ltd', '079-2550 1234');
    again.keys.push('instagram:ravi.insure');
    const second = await service.save('b', again);
    expect(second).toEqual({ id: first.id, name: 'Ravi Insurance', merged: true });
    expect(await profiles.count()).toBe(1);
    expect((await keys.findBy({ profileId: first.id })).map(k => k.linkKey).sort()).toEqual([
      'instagram:ravi.insure',
      'site:ravi.in',
    ]);
    // A new read of a site replaces what its last read gave.
    const saved = await profiles.findOneByOrFail({ id: first.id });
    expect(saved.data.phones.map(p => p.value)).toEqual(['079-2550 1234']);
    expect(saved.search).toContain('07925501234');
    expect(saved.search).not.toContain('9825011111');
  });

  it('folds the profiles a new build joins into the oldest of them', async () => {
    const a = await service.save('b', built('a.in', 'Alpha', '98250 11111'));
    const b = await service.save('b', built('b.in', 'Beta', '98250 22222'));
    await profiles.update(b.id, { createdAt: new Date('2020-01-01T00:00:00Z') });

    const both = built('c.in', 'Gamma', '98250 33333');
    both.keys.push('site:a.in', 'site:b.in');
    const joined = await service.save('b', both);
    expect(joined).toEqual({ id: b.id, name: 'Beta', merged: true });
    expect(await profiles.find()).toEqual([expect.objectContaining({ id: b.id })]);
    expect(await profiles.existsBy({ id: a.id })).toBe(false);
    const linked = await keys.find();
    expect(linked.map(k => k.linkKey).sort()).toEqual(['site:a.in', 'site:b.in', 'site:c.in']);
    expect(new Set(linked.map(k => k.profileId))).toEqual(new Set([b.id]));
    const { data } = await profiles.findOneByOrFail({ id: b.id });
    expect(data.phones.map(p => p.value).sort()).toEqual(['98250 11111', '98250 22222', '98250 33333']);
    expect(data.sources.map(s => s.key).sort()).toEqual(['site:a.in', 'site:b.in', 'site:c.in']);
  });

  it('keeps each business to its own profiles', async () => {
    const mine = await service.save('b', built('ravi.in', 'Ravi Insurance', '98250 11111'));
    const theirs = await service.save('other', built('ravi.in', 'Ravi (theirs)', '98250 99999'));
    expect(theirs).toMatchObject({ merged: false });
    expect(theirs.id).not.toBe(mine.id);

    expect((await service.list('b')).profiles.map(p => p.name)).toEqual(['Ravi Insurance']);
    expect((await service.list('b', '9825099999')).total).toBe(0);
    expect((await csv('b')).join('\n')).not.toContain('theirs');
    await expect(service.remove('b', theirs.id)).rejects.toBeInstanceOf(NotFoundException);
    expect(await profiles.count()).toBe(2);
    expect(await keys.count()).toBe(2);
  });

  it('searches by name, email, word and phone, however the phone is written', async () => {
    await service.save(
      'b',
      built('ravi.in', 'Ravi Insurance', '+91 98250 11111', {
        emails: [{ value: 'Hello@Ravi.in', from: 'https://ravi.in' }],
        about: '100% cover for families',
        people: [{ name: 'Kiran Shah', phones: ['98250 22222'], emails: [], details: '', from: 'https://ravi.in' }],
      }),
    );
    await service.save('b', built('kiran.in', 'Kiran Advisors', '98250 33333', { about: '1000 happy families' }));
    const found = async (q: string) => (await service.list('b', q)).profiles.map(p => p.name);

    expect(await found('ravi insur')).toEqual(['Ravi Insurance']);
    expect(await found('HELLO@ravi.in')).toEqual(['Ravi Insurance']);
    expect(await found('98250 11111')).toEqual(['Ravi Insurance']);
    expect(await found('+91-98250-11111')).toEqual(['Ravi Insurance']);
    expect(await found('09825011111')).toEqual(['Ravi Insurance']);
    // A person the site lists finds the site's profile.
    expect(await found('9825022222')).toEqual(['Ravi Insurance']);
    expect((await found('families')).sort()).toEqual(['Kiran Advisors', 'Ravi Insurance']);
    // % and _ are letters here, not "anything".
    expect(await found('100%')).toEqual(['Ravi Insurance']);
    expect(await found('_')).toEqual([]);
    expect(await found('nobody')).toEqual([]);
    expect((await found('   ')).length).toBe(2);
  });

  it('lists the last changed first, a page at a time', async () => {
    for (const [i, name] of ['One', 'Two', 'Three'].entries()) {
      const { id } = await service.save('b', built(`${name.toLowerCase()}.in`, name, `98250 0000${i}`));
      await profiles.update(id, { updatedAt: new Date(`2026-12-0${i + 1}T00:00:00Z`) });
    }
    const first = await service.list('b', undefined, 0, 2);
    expect(first.total).toBe(3);
    expect(first.profiles.map(p => p.name)).toEqual(['Three', 'Two']);
    expect(first.profiles[0]).toEqual({
      id: expect.any(String) as string,
      name: 'Three',
      createdAt: expect.any(Date) as Date,
      updatedAt: expect.any(Date) as Date,
      data: expect.objectContaining({ sources: [expect.objectContaining({ key: 'site:three.in' })] }) as ProfileData,
    });
    expect((await service.list('b', undefined, 2, 2)).profiles.map(p => p.name)).toEqual(['One']);
  });

  it('deletes a profile with its links, so the same link builds a new one', async () => {
    const first = await service.save('b', built('ravi.in', 'Ravi Insurance', '98250 11111'));
    await service.remove('b', first.id);
    expect(await profiles.count()).toBe(0);
    expect(await keys.count()).toBe(0);
    await expect(service.remove('b', first.id)).rejects.toThrow('Profile not found');
    const next = await service.save('b', built('ravi.in', 'Ravi Insurance', '98250 11111'));
    expect(next.merged).toBe(false);
    expect(next.id).not.toBe(first.id);
  });

  it('gives a CSV with a row for the business and one for each person it lists', async () => {
    await service.save(
      'b',
      built('ravi.in', '=Ravi, Insurance', '98250 11111', {
        emails: [{ value: 'hello@ravi.in', from: 'https://ravi.in' }],
        addresses: [{ value: '12, Ashram Road, Ahmedabad', from: 'https://ravi.in' }],
        accounts: [
          {
            platform: 'instagram',
            handle: 'ravi.insure',
            url: 'https://www.instagram.com/ravi.insure/',
            from: 'given',
          },
          { platform: 'whatsapp', handle: '919825011111', url: 'https://wa.me/919825011111', from: 'https://ravi.in' },
        ],
        links: [{ url: 'https://linktr.ee/ravi', text: 'All links', from: 'https://ravi.in' }],
        keywords: ['insurance', 'LIC agent'],
        people: [
          {
            name: 'Kiran Shah',
            phones: ['98250 22222'],
            emails: ['kiran@ravi.in'],
            details: 'Role: Advisor',
            from: 'https://ravi.in/team',
          },
        ],
      }),
    );
    await service.save('b', built('kiran.in', 'Kiran Advisors', '98250 33333'));

    const [head, ...rows] = await csv('b', 'ravi');
    expect(head).toBe(
      'Type,Name,Of,Phones,Emails,Address,Websites,Instagram,Facebook,YouTube,X,Telegram,Threads,LinkedIn,WhatsApp,Google Maps,Other links,About,Keywords,Details,Read from,Updated,Kind of business,Sells,Buyers,Places,Interests of its buyers,Interests of businesses like it,Brief made',
    );
    expect(rows).toHaveLength(2);
    // A name that starts like a formula is defused; a comma keeps the cell in quotes.
    expect(rows[0]).toMatch(
      /^Business,"'=Ravi, Insurance",,98250 11111,hello@ravi\.in,"12, Ashram Road, Ahmedabad",https:\/\/ravi\.in,https:\/\/www\.instagram\.com\/ravi\.insure\/,,,,,,,https:\/\/wa\.me\/919825011111,,https:\/\/linktr\.ee\/ravi,,"insurance, LIC agent",,https:\/\/ravi\.in,\d{4}-/,
    );
    expect(rows[1]).toBe(
      `Person,Kiran Shah,"'=Ravi, Insurance",98250 22222,kiran@ravi.in,,,,,,,,,,,,,,,Role: Advisor,https://ravi.in/team,,,,,,,,`,
    );
    // No brief: its seven cells are empty.
    expect(rows[0]).toMatch(/,,,,,,,$/);
    expect(await csv('b')).toHaveLength(4);
    expect(await csv('b', 'nobody')).toEqual([head]);
  });

  it('puts the brief in its seven columns', async () => {
    const { id } = await service.save('b', built('ravi.in', 'Ravi Insurance', '98250 11111'));
    profileBrief.mockResolvedValueOnce(BRIEF);
    await service.brief('b', id, signal);
    const [, row] = await csv('b');
    expect(row).toMatch(
      /,Insurance agency,Life insurance; Health insurance,Families,Ahmedabad,Health insurance; Parenting,Small business,2026-12-30T10:00:00\.000Z$/,
    );
  });

  describe('brief', () => {
    it('keeps the AI’s brief on the profile and finds the profile by its words', async () => {
      const { id } = await service.save('b', built('ravi.in', 'Ravi Insurance', '98250 11111'));
      profileBrief.mockResolvedValueOnce(BRIEF);
      const shown = await service.brief('b', id, signal);
      expect(shown.data.brief).toEqual(BRIEF);
      expect(shown.updatedAt).toBeInstanceOf(Date);
      expect(profileBrief).toHaveBeenCalledWith('b', expect.objectContaining({ name: 'Ravi Insurance' }), signal);
      expect((await service.list('b', 'parenting')).profiles.map(p => p.id)).toEqual([id]);
    });

    it('does not read a profile of another business', async () => {
      const { id } = await service.save('b', built('ravi.in', 'Ravi Insurance', '98250 11111'));
      await expect(service.brief('other', id, signal)).rejects.toThrow('Profile not found');
      expect(profileBrief).not.toHaveBeenCalled();
    });

    it('keeps what a build changed while the AI was asked', async () => {
      const { id } = await service.save('b', built('ravi.in', 'Ravi Insurance', '98250 11111'));
      profileBrief.mockImplementationOnce(async () => {
        await service.save('b', built('ravi.in', 'Ravi Insurance', '98250 99999'));
        return BRIEF;
      });
      await service.brief('b', id, signal);
      const row = await profiles.findOneByOrFail({ id });
      expect(row.data.phones.map(p => p.value)).toContain('98250 99999');
      expect(row.data.brief).toEqual(BRIEF);
    });

    it('saves nothing when the profile was deleted while the AI was asked', async () => {
      const { id } = await service.save('b', built('ravi.in', 'Ravi Insurance', '98250 11111'));
      profileBrief.mockImplementationOnce(async () => {
        await service.remove('b', id);
        return BRIEF;
      });
      await expect(service.brief('b', id, signal)).rejects.toThrow('Profile not found');
      expect(await profiles.count()).toBe(0);
    });

    it('leaves the profile as it was when the AI fails', async () => {
      const { id } = await service.save('b', built('ravi.in', 'Ravi Insurance', '98250 11111'));
      const failure = new BadGatewayException('The AI is busy');
      profileBrief.mockRejectedValueOnce(failure);
      await expect(service.brief('b', id, signal)).rejects.toBe(failure);
      expect((await profiles.findOneByOrFail({ id })).data.brief).toBeUndefined();
    });
  });

  it('starts a build whose profiles are saved for the business that asked', async () => {
    startProfiles.mockResolvedValue({ id: 'job' });
    const dto = { lines: ['https://ravi.in'] };
    expect(await service.build('b', dto)).toEqual({ id: 'job' });
    expect(startProfiles).toHaveBeenCalledWith('b', dto, expect.any(Function));
    const { id } = await startProfiles.mock.calls[0][2](built('ravi.in', 'Ravi Insurance', '98250 11111'));
    expect(await profiles.findOneByOrFail({ id })).toMatchObject({ businessId: 'b', name: 'Ravi Insurance' });
  });
});

describe('who may use profiles', () => {
  const profileService = {
    build: jest.fn().mockResolvedValue({ id: 'job', kind: 'profile', input: {}, target: '' }),
    list: jest.fn().mockResolvedValue({ total: 0, profiles: [] }),
    export: jest.fn(async function* () {
      await Promise.resolve();
      yield 'Type,Name\n';
    }),
    remove: jest.fn().mockResolvedValue(undefined),
    brief: jest.fn().mockResolvedValue({ id: 'p' }),
  };
  const businessService = { getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'default' }) };
  const controller = new (ScraperController as unknown as new (...deps: unknown[]) => ScraperController)(
    ...[null, businessService, null, null, null, null, null, null, profileService],
  );
  const response = () => {
    const written: string[] = [];
    const res = { set: jest.fn(), write: (piece: string) => written.push(piece), end: jest.fn(), once: jest.fn() };
    return { res: res as unknown as Response, written, set: res.set };
  };
  const ID = '6f1c2f0e-1c5b-4c58-9a44-1d2f3a4b5c6d';
  beforeEach(() => jest.clearAllMocks());

  it('is the super admin, never a key of a customer', async () => {
    for (const method of ['buildProfiles', 'profiles', 'exportProfiles', 'removeProfile', 'briefProfile'])
      expect(
        Reflect.getMetadata(
          REQUIRED_ROLE_KEY,
          Object.getOwnPropertyDescriptor(ScraperController.prototype, method)?.value as object,
        ),
      ).toBe(ApiKeyRole.ADMIN);
    expect(() => assertMayUseProfiles({ businessId: null } as ApiKey)).not.toThrow();
    expect(() => assertMayUseProfiles({ businessId: 'b1' } as ApiKey)).toThrow(ForbiddenException);

    // An admin key of a customer is refused before anything is read or started.
    const customer = { businessId: 'b1', role: ApiKeyRole.ADMIN } as ApiKey;
    await expect(controller.buildProfiles(customer, { lines: ['https://ravi.in'] })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(controller.profiles(customer, {})).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.exportProfiles(customer, {}, response().res)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.removeProfile(customer, ID)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.briefProfile(customer, ID, response().res)).rejects.toBeInstanceOf(ForbiddenException);
    for (const call of Object.values(profileService)) expect(call).not.toHaveBeenCalled();
  });

  it('works for the super admin, on the owner’s own business', async () => {
    const owner = { businessId: null, role: ApiKeyRole.ADMIN } as ApiKey;
    expect(await controller.buildProfiles(owner, { lines: ['https://ravi.in'] })).toMatchObject({ id: 'job' });
    expect(profileService.build).toHaveBeenCalledWith('default', { lines: ['https://ravi.in'] });
    await controller.profiles(owner, { q: 'ravi', offset: 25, limit: 10 });
    expect(profileService.list).toHaveBeenCalledWith('default', 'ravi', 25, 10);
    await controller.removeProfile(owner, ID);
    expect(profileService.remove).toHaveBeenCalledWith('default', ID);
    await controller.briefProfile(owner, ID, response().res);
    expect(profileService.brief).toHaveBeenCalledWith('default', ID, expect.any(AbortSignal));

    const { res, written, set } = response();
    await controller.exportProfiles(owner, { q: 'ravi' }, res);
    expect(profileService.export).toHaveBeenCalledWith('default', 'ravi');
    expect(set).toHaveBeenCalledWith({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="profiles.csv"',
    });
    // The byte-order mark first: Excel reads the file as UTF-8 by it.
    expect(written).toEqual(['\uFEFF', 'Type,Name\n']);
  });
});
