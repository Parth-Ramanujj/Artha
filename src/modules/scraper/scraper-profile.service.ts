import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, In, Raw, Repository } from 'typeorm';
import type { BuildProfilesDto } from './dto/scraper.dto';
import { ScrapeProfile, ScrapeProfileKey } from './entities/scrape-profile.entity';
import type { ScrapeJob } from './entities/scraper.entity';
import { BuiltProfile, mergeProfiles, ProfileData, ProfilePerson, searchText } from './scraper-profile-data';
import { PLATFORMS } from './scraper-profile-links';
import { csvCell, ScraperService } from './scraper.service';

export interface ProfileView {
  id: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
  data: ProfileData;
}

const PAGE = 25;
const EXPORT_CHUNK = 100;
/** One column per platform, in the order of PLATFORMS. */
const CSV_HEADERS = [
  ...['Type', 'Name', 'Of', 'Phones', 'Emails', 'Address', 'Websites'],
  ...['Instagram', 'Facebook', 'YouTube', 'X', 'Telegram', 'Threads', 'LinkedIn', 'WhatsApp', 'Google Maps'],
  ...['Other links', 'About', 'Keywords', 'Details', 'Read from', 'Updated'],
  ...['Kind of business', 'Sells', 'Buyers', 'Places', 'Interests of its buyers', 'Interests of businesses like it'],
  'Brief made',
];

const view = (p: ScrapeProfile): ProfileView => ({
  id: p.id,
  name: p.name,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
  data: p.data,
});

/**
 * The saved profiles of Web Scraping > Profiles: one per business or person, built from public web pages.
 * Every query is fenced to one business. Nothing here is logged: a profile is other people's contact details.
 */
@Injectable()
export class ScraperProfileService {
  constructor(
    @InjectRepository(ScrapeProfile, 'data') private readonly profiles: Repository<ScrapeProfile>,
    @InjectRepository(ScrapeProfileKey, 'data') private readonly keys: Repository<ScrapeProfileKey>,
    private readonly scraper: ScraperService,
  ) {}

  /** One profile per pasted line, built in the background; each is saved as soon as it is built. */
  build(businessId: string, dto: BuildProfilesDto): Promise<ScrapeJob> {
    return this.scraper.startProfiles(businessId, dto, built => this.save(businessId, built));
  }

  /** Stores what a build gave: into the profile that already has one of its links, or as a new one. */
  save(businessId: string, built: BuiltProfile): Promise<{ id: string; name: string; merged: boolean }> {
    return this.profiles.manager.transaction(async m => {
      const found = await m.find(ScrapeProfileKey, { where: { businessId, linkKey: In(built.keys) } });
      const ids = [...new Set(found.map(k => k.profileId))];
      const old = ids.length
        ? await m.find(ScrapeProfile, { where: { businessId, id: In(ids) }, order: { createdAt: 'ASC', id: 'ASC' } })
        : [];
      // The oldest profile keeps its id and name; the others that share a link are folded into it.
      const [first, ...rest] = old;
      const before = old.reduce<ProfileData | null>((all, p) => (all ? mergeProfiles(all, p.data) : p.data), null);
      const data = before ? mergeProfiles(before, built.data) : built.data;
      const name = (first?.name || built.name).slice(0, 200);
      const row = await m.save(ScrapeProfile, {
        ...(first && { id: first.id }),
        businessId,
        name,
        data,
        search: searchText(name, data),
      });
      if (rest.length) {
        const gone = rest.map(p => p.id);
        await m.update(ScrapeProfileKey, { businessId, profileId: In(gone) }, { profileId: row.id });
        await m.delete(ScrapeProfile, { businessId, id: In(gone) });
      }
      const have = new Set(found.map(k => k.linkKey));
      const fresh = built.keys.filter(k => !have.has(k));
      if (fresh.length) {
        await m.insert(
          ScrapeProfileKey,
          fresh.map(linkKey => ({ businessId, linkKey, profileId: row.id })),
        );
      }
      return { id: row.id, name, merged: !!first };
    });
  }

  async list(
    businessId: string,
    q?: string,
    offset = 0,
    limit = PAGE,
  ): Promise<{ total: number; profiles: ProfileView[] }> {
    const [rows, total] = await this.profiles.findAndCount({
      where: this.where(businessId, q),
      order: { updatedAt: 'DESC', id: 'ASC' },
      skip: offset,
      take: limit,
    });
    return { total, profiles: rows.map(view) };
  }

  async remove(businessId: string, id: string): Promise<void> {
    if (!(await this.profiles.existsBy({ id, businessId }))) throw new NotFoundException('Profile not found');
    await this.keys.delete({ businessId, profileId: id });
    await this.profiles.delete({ id, businessId });
  }

  /** Asks the AI what this profile's business sells and who buys from it, and keeps the answer on the profile. */
  async brief(businessId: string, id: string, signal: AbortSignal): Promise<ProfileView> {
    const profile = await this.profiles.findOneBy({ id, businessId });
    if (!profile) throw new NotFoundException('Profile not found');
    const brief = await this.scraper.profileBrief(businessId, { name: profile.name, data: profile.data }, signal);
    // Read again: a build may have changed or joined the profile while the AI was asked.
    return this.profiles.manager.transaction(async m => {
      const now = await m.findOneBy(ScrapeProfile, { id, businessId });
      if (!now) throw new NotFoundException('Profile not found');
      const data = { ...now.data, brief };
      await m.update(ScrapeProfile, { id, businessId }, { data, search: searchText(now.name, data) });
      return view(await m.findOneByOrFail(ScrapeProfile, { id, businessId }));
    });
  }

  /** The profiles as CSV, a piece at a time: one row per business, then one per person its pages list. */
  async *export(businessId: string, q?: string): AsyncGenerator<string> {
    const line = (cells: string[]) => `${cells.map(csvCell).join(',')}\n`;
    yield line(CSV_HEADERS);
    const where = this.where(businessId, q);
    for (let skip = 0; ; skip += EXPORT_CHUNK) {
      const rows = await this.profiles.find({
        where,
        order: { updatedAt: 'DESC', id: 'ASC' },
        skip,
        take: EXPORT_CHUNK,
      });
      const text = rows.map(
        p => line(businessRow(p)) + p.data.people.map(person => line(personRow(p, person))).join(''),
      );
      if (text.length) yield text.join('');
      if (rows.length < EXPORT_CHUNK) return;
    }
  }

  private where(businessId: string, q = ''): FindOptionsWhere<ScrapeProfile> {
    const typed = q.trim().toLowerCase();
    // A phone number is found however it was spaced, with or without its country code.
    const needle = /^[\d\s+().-]+$/.test(typed) ? typed.replace(/\D/g, '').slice(-10) : typed;
    if (!needle) return { businessId };
    return {
      businessId,
      search: Raw(column => `${column} LIKE :needle ESCAPE '!'`, { needle: `%${needle.replace(/[!%_]/g, '!$&')}%` }),
    };
  }
}

const all = (values: string[]) => values.join('; ');

function businessRow(p: ScrapeProfile): string[] {
  const d = p.data;
  const sites = d.sources.filter(s => s.kind === 'site').map(s => s.url);
  const other = [...d.sources.filter(s => s.kind === 'hub').map(s => s.url), ...d.links.map(l => l.url)].slice(0, 10);
  const b = d.brief;
  return [
    'Business',
    p.name,
    '',
    all(d.phones.map(v => v.value)),
    all(d.emails.map(v => v.value)),
    d.addresses.map(v => v.value).join(' | '),
    all(sites),
    ...PLATFORMS.map(platform => all(d.accounts.filter(a => a.platform === platform).map(a => a.url))),
    all(other),
    d.about,
    d.keywords.join(', '),
    '',
    all(d.sources.map(s => s.url)),
    p.updatedAt.toISOString(),
    b?.category ?? '',
    all(b?.sells ?? []),
    all(b?.buyers ?? []),
    all(b?.places ?? []),
    all(b?.buyerInterests ?? []),
    all(b?.alikeInterests ?? []),
    b?.madeAt ?? '',
  ];
}

function personRow(p: ScrapeProfile, person: ProfilePerson): string[] {
  const row = CSV_HEADERS.map(() => '');
  const set = (header: string, value: string) => (row[CSV_HEADERS.indexOf(header)] = value);
  set('Type', 'Person');
  set('Name', person.name);
  set('Of', p.name);
  set('Phones', all(person.phones));
  set('Emails', all(person.emails));
  set('Details', person.details);
  set('Read from', person.from);
  return row;
}
