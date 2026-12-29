/** What a saved profile holds, how two reads of the same business become one, and the text it is searched by. No network, no database. */
import { linkKind, type Platform } from './scraper-profile-links';
import { urlKey } from './scraper-urls';

/** A value and the page it was read from. For a link the user gave, `from` is the word 'given'. */
export interface Sourced {
  value: string;
  from: string;
}
export interface ProfileAccount {
  platform: Platform;
  handle: string;
  url: string;
  from: string;
}
export interface ProfilePerson {
  name: string;
  phones: string[];
  emails: string[];
  details: string;
  from: string;
}
/** A website or link-in-bio page that was read. `url`: a site's origin, a link page's address. */
export interface ProfileSource {
  key: string;
  kind: 'site' | 'hub';
  url: string;
  title: string;
  pages: number;
  readAt: string;
}
/** What an AI said this business is, from its own web pages. Suggestions, not measured data. */
export interface ProfileBrief {
  /** The kind of business, in a few words. */
  category: string;
  sells: string[];
  buyers: string[];
  places: string[];
  /** Interest words to try in an ad tool to reach its buyers. */
  buyerInterests: string[];
  /** Interest words to try in an ad tool to reach businesses like this one. */
  alikeInterests: string[];
  /** The pages whose text the AI was given. */
  from: string[];
  madeAt: string;
}
export interface ProfileData {
  names: Sourced[];
  phones: Sourced[];
  emails: Sourced[];
  addresses: Sourced[];
  about: string;
  keywords: string[];
  accounts: ProfileAccount[];
  sources: ProfileSource[];
  /** Found but not read. */
  links: { url: string; text: string; from: string }[];
  people: ProfilePerson[];
  /** What the last build could not do. */
  notes: string[];
  /** Made on request (scraper-profile-brief.ts). A build never makes one and never removes one. */
  brief?: ProfileBrief;
}
export interface BuiltProfile {
  name: string;
  /** The websites and link pages that were read, and the accounts the user wrote: a later build with one of them is the same profile. */
  keys: string[];
  data: ProfileData;
}

export const emptyProfile = (): ProfileData => ({
  names: [],
  phones: [],
  emails: [],
  addresses: [],
  about: '',
  keywords: [],
  accounts: [],
  sources: [],
  links: [],
  people: [],
  notes: [],
});

/** The same number however it is written: its last 10 digits, or all of them when fewer. */
export const phoneKey = (value: string): string => value.replace(/\D/g, '').slice(-10);

const lower = (value: string) => value.trim().toLowerCase();

/** Old entries first, then the fresh ones; one per key, an empty key dropped, the first `most` kept. */
function once<T>(old: T[], fresh: T[], key: (item: T) => string, most: number): T[] {
  const kept = new Map<string, T>();
  for (const item of [...old, ...fresh]) {
    const k = key(item);
    if (k && !kept.has(k)) kept.set(k, item);
  }
  return [...kept.values()].slice(0, most);
}

/** One profile out of what was saved and what a build just read. */
export function mergeProfiles(old: ProfileData, fresh: ProfileData): ProfileData {
  // A new read of a source replaces what its last read gave; what the user wrote ('given') always stays.
  const reread = new Set(fresh.sources.map(s => s.key));
  const stays = (item: { from: string }) => !reread.has(linkKind(item.from)?.key ?? '');
  const sourced = (o: Sourced[], f: Sourced[], key: (value: string) => string, most: number) =>
    once(o.filter(stays), f, item => key(item.value), most);
  const sources = new Map([...old.sources, ...fresh.sources].map(s => [s.key, s]));
  const brief = old.brief ?? fresh.brief;
  return {
    names: sourced(old.names, fresh.names, lower, 5),
    phones: sourced(old.phones, fresh.phones, phoneKey, 20),
    emails: sourced(old.emails, fresh.emails, lower, 20),
    addresses: sourced(old.addresses, fresh.addresses, v => lower(v.replace(/\s+/g, ' ')), 5),
    about: fresh.about || old.about,
    keywords: once(old.keywords, fresh.keywords, lower, 20),
    accounts: once(old.accounts.filter(stays), fresh.accounts, a => `${a.platform}:${a.handle.toLowerCase()}`, 40),
    sources: [...sources.values()],
    links: once(old.links.filter(stays), fresh.links, l => urlKey(l.url), 30),
    people: once(
      old.people.filter(stays),
      fresh.people,
      // A person with no name, phone and email is nobody.
      p =>
        p.name.trim() || p.phones.length || p.emails.length
          ? `${lower(p.name)}|${phoneKey(p.phones[0] ?? '')}|${lower(p.emails[0] ?? '')}`
          : '',
      200,
    ),
    notes: fresh.notes.slice(0, 10),
    ...(brief && { brief }),
  };
}

/**
 * Everything a profile is found by, in lower case; phones as digits, so "98765 43210" finds "9876543210".
 * The words are cut at 20,000 characters; the phones and emails never are: erasing a person finds a profile by them.
 */
export function searchText(name: string, data: ProfileData): string {
  const digits = (phone: string) => phone.replace(/\D/g, '');
  const flat = (parts: string[]) => parts.join(' ').toLowerCase().replace(/\s+/g, ' ').trim();
  const words = [
    name,
    ...data.names.map(n => n.value),
    ...data.keywords,
    data.about,
    ...(data.brief
      ? [
          data.brief.category,
          ...data.brief.sells,
          ...data.brief.buyers,
          ...data.brief.places,
          ...data.brief.buyerInterests,
          ...data.brief.alikeInterests,
        ]
      : []),
    ...data.accounts.map(a => a.handle),
    ...data.sources.map(s => s.key.replace(/^(site|hub):/, '')),
    ...data.people.map(p => p.name),
  ];
  const contacts = [
    ...data.phones.map(p => digits(p.value)),
    ...data.emails.map(e => e.value),
    ...data.people.flatMap(p => [...p.phones.map(digits), ...p.emails]),
  ];
  return `${flat(words).slice(0, 20_000)} ${flat(contacts)}`.trim();
}
