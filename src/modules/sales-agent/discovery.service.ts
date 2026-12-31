import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import * as path from 'path';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, MoreThanOrEqual, Repository } from 'typeorm';
import { isSsrfProtectionEnabled, withSafeFetch } from '../../common/security/ssrf-guard';
import { DEFAULT_DATA_DIR } from '../../config/configuration';
import { CompanySignal, SalesActivity, SalesCompany, SalesProspect } from './entities/sales-agent.entity';
import { loadDoNotContact, samePerson, saveNewProspect } from './do-not-contact';
import { SEARCH_USAGE, startOfIstDay, usageSum } from './deleted-leads';
import { callsLeft, ceilingNotice, type PaidCalls, RESULTS_PER_CALL } from './paid-calls';
import { searchGoogleMaps } from './google-maps';
import { normalizePhone } from './sales-rules';
import { buildOverpassQuery, closeEnough, explicitSplit, parseBusiness, tokenize } from './search-query';

const USER_AGENT = 'Artha-SalesAgent/1.0 (+https://github.com/rmyndharis/Artha)';
const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const MAX_PAGE_BYTES = 1_500_000;
/**
 * Dial codes for numbers listed without one.
 * shortcut: common countries only; elsewhere local numbers stay as listed. Add a country here when needed.
 */
const DIAL_CODES: Record<string, string> = {
  IN: '91',
  US: '1',
  CA: '1',
  GB: '44',
  AU: '61',
  NZ: '64',
  AE: '971',
  SA: '966',
  QA: '974',
  KW: '965',
  OM: '968',
  BH: '973',
  SG: '65',
  MY: '60',
  ID: '62',
  PH: '63',
  TH: '66',
  VN: '84',
  JP: '81',
  KR: '82',
  CN: '86',
  HK: '852',
  PK: '92',
  BD: '880',
  LK: '94',
  NP: '977',
  ZA: '27',
  NG: '234',
  KE: '254',
  EG: '20',
  TR: '90',
  IL: '972',
  DE: '49',
  FR: '33',
  IT: '39',
  ES: '34',
  NL: '31',
  BE: '32',
  CH: '41',
  AT: '43',
  SE: '46',
  NO: '47',
  DK: '45',
  FI: '358',
  IE: '353',
  PT: '351',
  PL: '48',
  RU: '7',
  BR: '55',
  MX: '52',
  AR: '54',
  CO: '57',
  CL: '56',
  PE: '51',
};

/** A pickable area: a state, district, taluka/county, or a city/town/village inside the smallest one. */
export interface Region {
  /** `r<id>` for an OSM boundary relation, `n<id>` for a place node. */
  id: string;
  name: string;
  /** OSM admin_level (4 = state, 5 = district, 6 = taluka/county...); 99 for places. */
  level: number;
  lat: number;
  lng: number;
  /** Covers the area: half its bounding-box diagonal, or a size by place type. */
  radiusKm: number;
}

/** Each area list is fetched live the first time it is picked, then kept here (key '' = states). */
const REGION_CACHE_DIR = path.join(DEFAULT_DATA_DIR, 'region-cache');

const PLACE_RADIUS_KM: Record<string, number> = {
  city: 12,
  town: 5,
  suburb: 2,
  quarter: 1.5,
  neighbourhood: 1,
  village: 2,
};
/** Photon results that are places (cities, areas, districts), not shops or streets. */
const PLACE_KEYS = new Set(['place', 'boundary']);

const TECH: Array<[string, RegExp]> = [
  ['WordPress', /wp-content\//i],
  ['Shopify', /cdn\.shopify\.com/i],
  ['Wix', /static\.wixstatic\.com|wix\.com/i],
  ['Squarespace', /squarespace\.com/i],
  ['HubSpot', /js\.hs-scripts\.com|hubspot/i],
  ['Calendly', /calendly\.com/i],
  ['WooCommerce', /woocommerce/i],
];
const BOOKING_HINTS =
  /calendly|acuityscheduling|setmore|simplybook|book-?now|book an appointment|schedule-?appointment|practo|zocdoc|fresha|booksy/i;
const INBOX_PREFERRED = ['owner', 'office', 'info', 'contact', 'hello', 'sales', 'enquiry', 'enquiries', 'admin'];

export interface DiscoverInput {
  /** Free text, e.g. "insurance agent ahmedabad" or "dentist near Bopal". */
  query: string;
  /** Other kinds of business the owner sells to, tried in turn while a search adds nothing new. */
  fallbackQueries?: string[];
  /** Optional place, used when the query names none. */
  location?: string;
  radiusKm?: number;
  limit?: number;
  /** Where to look; 'all' tries every source in order and skips one that fails or is out of quota. */
  source?: DiscoverChoice;
  /** Prepended to local phone numbers in listings. */
  countryCode?: string;
  /** Split the radius into small cells and search each: sources cap results per search, cells don't. */
  grid?: boolean;
  /** Search radius of one grid cell. */
  cellKm?: number;
  /** Also search the category's other words ("insurance agent" -> "lic agent", "bima agent"). */
  expand?: boolean;
  /** Areas or pincodes to sweep one after another; the query then needs no place. */
  areas?: string[];
  /** Keep only businesses with a phone number: only they are found, counted, limited and made leads. */
  phoneOnly?: boolean;
  /** ISO country code for geocoding, phone numbers and source filters. Default IN. */
  country?: string;
  /** Picked regions (from regions()) to search, each with its own centre and radius. */
  places?: Array<{ name: string; lat: number; lng: number; radiusKm: number }>;
}

/** Live state of a background search, polled by the dashboard. */
export interface DiscoverJob {
  running: boolean;
  progress: string;
  found: number;
  added: number;
  sources: SourceRun[];
  startedAt: string;
  error?: string;
  result?: DiscoverResult;
  stop?: boolean;
}

/**
 * Biggest free allowance first: 'all' walks this order. google/serpapi/apify/outscraper all read
 * Google Maps and share Google place ids; the rest have their own map data.
 */
export const DISCOVER_SOURCES = [
  'osm',
  'tomtom',
  'here',
  'google',
  'foursquare',
  'serpapi',
  'apify',
  'web',
  'outscraper',
] as const;
/** Google Maps read by our own browser: free, but heavy use gets the server's IP limited, so never part of 'all'. */
export const OPT_IN_SOURCES = ['gmaps'] as const;
export type DiscoverSource = (typeof DISCOVER_SOURCES)[number] | (typeof OPT_IN_SOURCES)[number];
export const DISCOVER_CHOICES = [...DISCOVER_SOURCES, ...OPT_IN_SOURCES, 'all'] as const;
export type DiscoverChoice = (typeof DISCOVER_CHOICES)[number];
/** Sources without a key of the platform; every other one costs a paid request. */
const FREE_SOURCES: readonly DiscoverChoice[] = ['osm', 'gmaps'];
/** New businesses one search adds when the caller names no number. */
export const DEFAULT_DISCOVER_LIMIT = 300;

export interface SourceRun {
  source: DiscoverSource;
  found: number;
  added: number;
  error?: string;
}

/** One business from any source, before it is stored. */
export interface LookupInput {
  query: string;
  pincode: string;
  limit?: number;
  source?: DiscoverChoice;
  countryCode?: string;
}

export interface LookupBusiness {
  name: string;
  phone: string;
  location: string;
}

interface Listing {
  externalId: string;
  name: string;
  website: string;
  phone: string;
  street: string;
  city: string;
  /** The map's own category words, from sources that give them. */
  kind?: string;
}

/**
 * A map hit that is the business asked for. Fuzzy map search turns "agent" into "Argent Tailor" and
 * "bima" into "Biba", so a hit from a source that gives categories must name a business word exactly,
 * in its category or its name. Sources without categories are kept as they come.
 */
export function fitsBusiness(listing: Listing, words: string[]): boolean {
  if (listing.kind === undefined || !words.length) return true;
  const own = tokenize(`${listing.kind} ${listing.name}`);
  return words.some(w => own.includes(w));
}

interface GooglePlace {
  id: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  internationalPhoneNumber?: string;
  nationalPhoneNumber?: string;
  websiteUri?: string;
}

export interface DiscoverResult {
  found: number;
  added: number;
  /** How the query was read, shown back so a wrong guess is obvious. */
  understood: { business: string; nameWords: string[]; place: string; radiusKm: number; source: DiscoverChoice };
  /** One row per source tried. */
  sources: SourceRun[];
  /** Areas from the sweep list that could not be found. */
  skippedAreas: string[];
  /** Why the search stopped early, for the user. */
  notice?: string;
}

/**
 * Circle centres covering a circle of `radiusKm` with circles of `cellKm` (square grid, spacing r*sqrt2).
 * Made one at a time: a country in 1 km cells is millions of them, and a search stops long before the last.
 */
export function* gridCells(lat: number, lng: number, radiusKm: number, cellKm: number) {
  const r = Math.max(cellKm, 1);
  if (radiusKm <= r) {
    yield { lat, lng, radiusKm };
    return;
  }
  const step = r * Math.SQRT2;
  const n = Math.ceil(radiusKm / step);
  const kmPerLng = 111 * Math.max(Math.cos((lat * Math.PI) / 180), 0.01);
  for (let i = -n; i <= n; i++) {
    for (let j = -n; j <= n; j++) {
      const [dy, dx] = [i * step, j * step];
      // Keep cells that touch the search circle.
      if (Math.hypot(dx, dy) - r > radiusKm) continue;
      yield { lat: lat + dy / 111, lng: lng + dx / kmPerLng, radiusKm: r };
    }
  }
}

/** "insurance agent" with keywords [insurance, lic, bima] -> insurance agent, lic agent, bima agent. */
export function expandQueries(what: string, keywords: string[]): string[] {
  const rest = tokenize(what).filter(t => !keywords.some(k => closeEnough(t, k)));
  return [...new Set([what.trim(), ...keywords.map(k => [k, ...rest].join(' '))])];
}

/** Sites that list other businesses; a web search hit on them is not a business. */
const DIRECTORY_SITES =
  /(^|\.)(justdial|indiamart|sulekha|tradeindia|exportersindia|yellowpages|asklaila|grotal|facebook|instagram|linkedin|youtube|twitter|x|wikipedia|quora|reddit|google|practo|zomato|swiggy|magicbricks|99acres|housing|naukri|indeed|glassdoor|amazon|flipkart|policybazaar|mouthshut|yelp|tripadvisor|pinterest|medium)\./i;

/** Map zoom that roughly shows `radiusKm` around a point (for SerpApi's `ll`). */
export function zoomFor(radiusKm: number): number {
  return Math.min(Math.max(Math.round(14 - Math.log2(radiusKm / 2)), 3), 21);
}

/** Same business across sources: "Shree Ganesh Traders." == "shree ganesh traders". */
export function nameKey(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

interface Place {
  lat: number;
  lng: number;
  label: string;
  /** ISO 3166-1 alpha-2, e.g. IN, US. */
  country: string;
  /** Set for picked regions: searches this far instead of the form's radius. */
  radiusKm?: number;
}

interface Bounds {
  minlat: number;
  minlon: number;
  maxlat: number;
  maxlon: number;
}

interface OverpassElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  bounds?: Bounds;
  tags?: Record<string, string>;
}

/** A boundary relation as a Region: centre of its box, radius half the box diagonal. */
export function regionOf(el: OverpassElement): Region | null {
  const b = el.bounds;
  const name = el.tags?.['name:en'] || el.tags?.name;
  if (!b || !name) return null;
  const lat = (b.minlat + b.maxlat) / 2;
  const lng = (b.minlon + b.maxlon) / 2;
  const kmPerLng = 111 * Math.max(Math.cos((lat * Math.PI) / 180), 0.01);
  const radiusKm = Math.hypot((b.maxlat - b.minlat) * 111, (b.maxlon - b.minlon) * kmPerLng) / 2;
  return { id: `r${el.id}`, name, level: Number(el.tags?.admin_level) || 0, lat, lng, radiusKm };
}

/** Share of `inner`'s box that lies inside `outer`'s box (0..1). */
export function boxOverlap(inner: Bounds, outer: Bounds): number {
  const w = Math.max(0, Math.min(inner.maxlon, outer.maxlon) - Math.max(inner.minlon, outer.minlon));
  const h = Math.max(0, Math.min(inner.maxlat, outer.maxlat) - Math.max(inner.minlat, outer.minlat));
  const area = (inner.maxlon - inner.minlon) * (inner.maxlat - inner.minlat);
  return area > 0 ? (w * h) / area : 0;
}

interface PhotonFeature {
  geometry: { coordinates: [number, number] };
  properties: {
    name?: string;
    city?: string;
    district?: string;
    county?: string;
    state?: string;
    countrycode?: string;
    osm_key: string;
    osm_value?: string;
    /** [minLng, maxLat, maxLng, minLat] */
    extent?: [number, number, number, number];
  };
}

/** Radius (km) that covers a lat/lng box from its centre, at least 1 km. */
export function boxRadiusKm(minLat: number, maxLat: number, minLng: number, maxLng: number): number {
  const h = ((maxLat - minLat) / 2) * 111;
  const w = ((maxLng - minLng) / 2) * 111 * Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  return Math.max(1, Math.round(Math.max(h, w) * 10) / 10);
}

export function domainOf(url: string): string {
  try {
    return new URL(url.startsWith('http') ? url : `https://${url}`).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

/** Free website signals (no model call): ads, booking, schema, tech, contact addresses. */
export function readSignals(html: string, domain: string, countryCode = '') {
  const signals: CompanySignal[] = [];
  if (/googleadservices\.com|gtag\/js\?id=AW-|google_conversion/i.test(html)) {
    signals.push({ code: 'RUNNING_GOOGLE_ADS', detail: 'Google Ads conversion tag on the homepage' });
  }
  if (/connect\.facebook\.net\/[^"']*fbevents\.js|fbq\(['"]init/i.test(html)) {
    signals.push({ code: 'RUNNING_META_ADS', detail: 'Meta pixel on the homepage' });
  }
  if (!BOOKING_HINTS.test(html)) signals.push({ code: 'NO_ONLINE_BOOKING', detail: 'No online booking found' });
  if (!(/application\/ld\+json/i.test(html) && /"@type"/.test(html))) {
    signals.push({ code: 'NO_SCHEMA_MARKUP', detail: 'No structured data (schema.org)' });
  }
  const tech = TECH.filter(([, re]) => re.test(html)).map(([name]) => name);
  if (tech.length) signals.push({ code: 'TECH_STACK', detail: tech.join(', ') });
  if (/wa\.me\/|api\.whatsapp\.com/i.test(html))
    signals.push({ code: 'HAS_WHATSAPP_LINK', detail: 'Links to WhatsApp' });

  const emails = new Set<string>();
  for (const m of html.matchAll(/(?:mailto:)?([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/gi)) {
    const e = m[1].toLowerCase();
    if (domain && (e.endsWith(`@${domain}`) || e.endsWith(`.${domain}`)) && !/\.(png|jpg|gif|webp|svg)$/.test(e)) {
      emails.add(e);
    }
  }
  const ranked = [...emails].sort((a, b) => rank(a) - rank(b));
  // wa.me numbers are always international; tel: links may be local.
  const phones = [
    ...[...html.matchAll(/wa\.me\/\+?(\d{8,15})/gi)].map(m => m[1]),
    ...[...html.matchAll(/tel:(\+?[\d\s()-]{8,20})/gi)].map(m => normalizePhone(m[1], countryCode)),
  ];
  return { signals, email: ranked[0] ?? '', phone: phones.find(p => p.length >= 8 && p.length <= 15) ?? '' };
}

function rank(email: string): number {
  const i = INBOX_PREFERRED.indexOf(email.split('@')[0]);
  return i < 0 ? INBOX_PREFERRED.length : i;
}

@Injectable()
export class SalesDiscoveryService {
  private readonly logger = new Logger(SalesDiscoveryService.name);
  private readonly geoCache = new Map<string, Place>();

  constructor(
    @InjectRepository(SalesCompany, 'data') private readonly companies: Repository<SalesCompany>,
    @InjectRepository(SalesProspect, 'data') private readonly prospects: Repository<SalesProspect>,
    @InjectRepository(SalesActivity, 'data') private readonly activity: Repository<SalesActivity>,
  ) {}

  private readonly jobs = new Map<string, DiscoverJob>();
  /** Stop aborts this, so a fetch in flight (one Google Maps scrape takes minutes) is not waited for. */
  private readonly aborts = new WeakMap<DiscoverJob, AbortController>();

  /** Starts a search in the background (grid and area sweeps can take a long time); poll with jobStatus(). */
  startDiscover(businessId: string, input: DiscoverInput): DiscoverJob {
    if (this.jobs.get(businessId)?.running) {
      throw new BadRequestException('A search is already running. Wait for it to finish or stop it.');
    }
    const job: DiscoverJob = {
      running: true,
      progress: 'Starting…',
      found: 0,
      added: 0,
      sources: [],
      startedAt: new Date().toISOString(),
    };
    this.jobs.set(businessId, job);
    this.aborts.set(job, new AbortController());
    this.discoverWithFallback(businessId, input, job)
      .then(result => Object.assign(job, { result, progress: job.stop ? 'Stopped' : 'Done' }))
      .catch(err =>
        // Stopped before anything was found is not a failure.
        Object.assign(
          job,
          job.stop ? { progress: 'Stopped' } : { error: err instanceof Error ? err.message : String(err) },
        ),
      )
      .finally(() => (job.running = false));
    return job;
  }

  /**
   * Searches the asked kind of business; while that adds no new business, moves on to the owner's other
   * kinds of business, same place. Each kind is its own search in the Searches list.
   */
  async discoverWithFallback(businessId: string, input: DiscoverInput, job?: DiscoverJob): Promise<DiscoverResult> {
    const kinds = new Map<string, string>();
    for (const q of [input.query, ...(input.fallbackQueries ?? [])]) {
      if (q.trim() && !kinds.has(q.trim().toLowerCase())) kinds.set(q.trim().toLowerCase(), q.trim());
    }
    let result: DiscoverResult | undefined;
    let error: unknown;
    let where = input;
    const paid = await this.paidCalls(businessId);
    try {
      for (const query of kinds.values()) {
        if (job?.stop) break;
        try {
          result = await this.discover(businessId, { ...where, query }, job, paid);
          error = undefined;
          if (result.added > 0) break;
          // "doctors in Bopal" named its place in the text: the next kinds search the same place.
          if (!input.places?.length && !input.areas?.length) where = { ...input, location: result.understood.place };
        } catch (err) {
          error = err; // e.g. this kind names no place: the next one may still work
        }
        if (!FREE_SOURCES.includes(input.source ?? 'osm') && !callsLeft(paid)) break;
        if (job) job.progress = `Nothing new for "${query}", trying the next kind of business…`;
      }
    } finally {
      // All kinds together are the one search the user started: with nothing new it counts as one lead.
      await this.logUsage(businessId, paid, paid.answered && !paid.added ? 1 : 0);
    }
    if (!result) throw error;
    return result;
  }

  /** Paid calls per business today, also those of searches still running. */
  private readonly callsToday = new Map<string, PaidCalls['today']>();

  /** A fresh count for one search or lookup, on top of what the business used today. */
  private async paidCalls(businessId: string): Promise<PaidCalls> {
    const dayStart = startOfIstDay(new Date());
    const day = dayStart.getTime();
    if (this.callsToday.get(businessId)?.day !== day) {
      const entries = await this.activity.find({
        where: { businessId, type: SEARCH_USAGE, createdAt: MoreThanOrEqual(dayStart) },
      });
      // Another search may have read it meanwhile: both count in the same place.
      if (this.callsToday.get(businessId)?.day !== day) {
        this.callsToday.set(businessId, { day, calls: usageSum(entries, 'calls') });
      }
    }
    return { calls: 0, today: this.callsToday.get(businessId)!, answered: false, added: 0, closed: false };
  }

  /**
   * Ends the count and keeps it in the activity log, which deleting a search does not touch.
   * shortcut: written when the search ends, so one cut off by a restart is not counted; write it per cell if that matters.
   */
  private async logUsage(businessId: string, paid: PaidCalls, leads: number): Promise<void> {
    paid.closed = true;
    if (!paid.calls && !leads) return;
    await this.activity.save(
      this.activity.create({ businessId, type: SEARCH_USAGE, details: { leads, calls: paid.calls } }),
    );
  }

  jobStatus(businessId: string): DiscoverJob | null {
    return this.jobs.get(businessId) ?? null;
  }

  stopDiscover(businessId: string): DiscoverJob | null {
    const job = this.jobs.get(businessId);
    if (job?.running) {
      Object.assign(job, { stop: true, progress: 'Stopping…' });
      this.aborts.get(job)?.abort();
    }
    return job ?? null;
  }

  /**
   * Businesses with a phone inside one Indian pincode, for a partner to pass on (e.g. as leads to its
   * own agents). Nothing is stored: they never join this account's companies or leads, so the sales
   * agent never contacts them. One quick map search per source, no grid. `paid`: a paid provider answered.
   */
  async lookup(
    businessId: string,
    input: LookupInput,
  ): Promise<{ businesses: LookupBusiness[]; paid: boolean; notice?: string }> {
    const business = parseBusiness(input.query);
    if (!business.category && !business.nameWords.length) {
      throw new BadRequestException('Say what kind of business to find, e.g. "grocery" or "clinic"');
    }
    let place: Place;
    try {
      place = await this.geocode(input.pincode, 'IN');
    } catch {
      throw new BadRequestException(`Pincode ${input.pincode} was not found`);
    }
    const limit = Math.min(Math.max(input.limit ?? 5, 1), 50);
    const choice = input.source ?? 'osm';
    const mustMatch = business.category
      ? [...business.category.keywords, ...business.category.names]
      : business.nameWords;
    const out: LookupBusiness[] = [];
    const phones = new Set<string>();
    const paid = await this.paidCalls(businessId);
    let notice: string | undefined;
    try {
      for (const source of choice === 'all' ? DISCOVER_SOURCES : [choice]) {
        if (out.length >= limit) break;
        if (!FREE_SOURCES.includes(source) && !callsLeft(paid)) {
          notice = ceilingNotice(paid);
          break;
        }
        let listings: Listing[];
        try {
          const radiusKm = place.radiusKm ?? 3;
          listings = await this.fetchListings(source, input.query, business, place, radiusKm, limit * 4, paid);
        } catch (err) {
          if (choice !== 'all') throw err;
          continue; // out of quota, no key or down: try the next source
        }
        for (const l of listings) {
          const phone = normalizePhone(l.phone, input.countryCode || '91');
          if (!l.name || !phone || phones.has(phone) || !fitsBusiness(l, mustMatch)) continue;
          phones.add(phone);
          const location = [l.street, l.city].filter(Boolean).join(', ');
          out.push({ name: l.name.slice(0, 200), phone, location: location.slice(0, 200) });
          if (out.length >= limit) break;
        }
      }
    } finally {
      await this.logUsage(businessId, paid, 0); // the caller counts the lead
    }
    if (notice && !out.length) throw new BadRequestException(notice);
    return { businesses: out, paid: paid.answered, notice };
  }

  /**
   * Finds businesses in India and stores only the new ones. For each source (or all of them in turn):
   * every area x every query word x every grid cell. `job`, when given, gets live progress and can stop it.
   */
  async discover(
    businessId: string,
    input: DiscoverInput,
    job?: DiscoverJob,
    paid?: PaidCalls,
  ): Promise<DiscoverResult> {
    paid ??= await this.paidCalls(businessId);
    const country = (input.country || 'IN').toUpperCase();
    const areas = [...new Set((input.areas ?? []).map(a => a.trim()).filter(Boolean))];
    const skippedAreas: string[] = [];
    let what = input.query.trim();
    const places: Place[] = [];
    if (input.places?.length) {
      for (const p of input.places)
        places.push({ lat: p.lat, lng: p.lng, label: p.name, country, radiusKm: p.radiusKm });
    } else if (areas.length) {
      for (const area of areas) {
        if (job?.stop) break;
        try {
          places.push(await this.geocode(area, country));
        } catch {
          skippedAreas.push(area);
        }
      }
      if (!places.length) {
        throw new BadRequestException(`None of the areas were found in ${country}: ${areas.join(', ')}`);
      }
    } else {
      const split = await this.splitQuery(input.query, country, input.location);
      what = split.what;
      places.push(split.place);
    }
    const business = parseBusiness(what);
    if (!business.category && !business.nameWords.length) {
      throw new BadRequestException(
        `Say what kind of business to find, e.g. "insurance agent ${places[0].label.split(',')[0]}"`,
      );
    }
    // No upper cap: a big radius is just slower (and OpenStreetMap may time out).
    const radiusKm = Math.max(input.radiusKm ?? 10, 1);
    const limit = Math.max(input.limit ?? DEFAULT_DISCOVER_LIMIT, 1);
    const choice = input.source ?? 'osm';
    if (choice !== 'all' && !FREE_SOURCES.includes(choice) && !callsLeft(paid)) {
      throw new BadRequestException(ceilingNotice(paid));
    }
    const queries = input.expand && business.category ? expandQueries(what, business.category.keywords) : [what];
    const mustMatch = business.category
      ? [...business.category.keywords, ...business.category.names]
      : business.nameWords;
    const industry = (business.category?.label ?? business.nameWords.join(' ')).slice(0, 100);
    const understood = {
      business: industry,
      nameWords: business.nameWords,
      place: places.map(p => p.label.split(',')[0]).join(', '),
      radiusKm,
      source: choice,
    };
    const seen = await this.seenKeys(businessId);
    // One activity row per search: the Searches list shows it, and each company it finds points at it.
    const search = await this.activity.save(
      this.activity.create({
        businessId,
        type: 'discover',
        details: { query: input.query, ...understood, running: true },
      }),
    );

    const sources: SourceRun[] = [];
    let added = 0;
    let failure: string | undefined;
    const signal = job && this.aborts.get(job)?.signal;
    const stopped = new Promise<null>(resolve => {
      if (signal?.aborted) resolve(null);
      signal?.addEventListener('abort', () => resolve(null), { once: true });
    });
    try {
      for (const source of choice === 'all' ? DISCOVER_SOURCES : [choice]) {
        // Checked before each request: a source that uses up the last one keeps what it found.
        const spent = () => !FREE_SOURCES.includes(source) && !callsLeft(paid);
        if (added >= limit || job?.stop || spent()) break; // 'all' stops once enough new businesses are in
        const run: SourceRun = { source, found: 0, added: 0 };
        sources.push(run);
        try {
          // OSM searches by category tags, so other words of the same category find nothing new there.
          const words = source === 'osm' ? [what] : queries;
          for (const [pi, place] of places.entries()) {
            // Web search has no map area: one search per area and word is all it can do.
            const r = place.radiusKm ?? radiusKm;
            const cellKm = input.grid && source !== 'web' ? (input.cellKm ?? 5) : r;
            const about =
              cellKm < r ? ` of about ${Math.ceil((Math.PI * (r + cellKm) ** 2) / (2 * cellKm ** 2))}` : '/1';
            for (const [wi, word] of words.entries()) {
              let ci = 0;
              for (const cell of gridCells(place.lat, place.lng, r, cellKm)) {
                ci++;
                if (added >= limit || job?.stop || spent()) break;
                if (job) {
                  job.progress =
                    `${source}: area ${pi + 1}/${places.length}, word ${wi + 1}/${words.length} "${word}", ` +
                    `cell ${ci}${about}`;
                }
                const at = { ...place, lat: cell.lat, lng: cell.lng };
                const dial = DIAL_CODES[country] ?? (country === 'IN' ? (input.countryCode ?? '') : '');
                // Stop pressed mid-fetch: the fetch is left behind and whatever it returns is dropped.
                const fetched = await Promise.race([
                  this.fetchListings(source, word, parseBusiness(word), at, cell.radiusKm, limit, paid, signal),
                  stopped,
                ]);
                if (!fetched) break;
                const listings = fetched.filter(
                  l => fitsBusiness(l, mustMatch) && (!input.phoneOnly || normalizePhone(l.phone, dial)),
                );
                const n = await this.store(
                  businessId,
                  listings,
                  industry,
                  place,
                  dial,
                  seen,
                  search.id,
                  limit - added,
                  !!input.phoneOnly,
                );
                run.found += listings.length;
                run.added += n;
                added += n;
                paid.added += n;
                if (job) Object.assign(job, { found: job.found + listings.length, added, sources });
              }
            }
          }
        } catch (err) {
          if (choice !== 'all') throw err;
          // Out of quota, no key or down: keep what it found and move on to the next source.
          run.error = err instanceof Error ? err.message : String(err);
        }
      }
      if (sources.length && sources.every(r => r.error && !r.added)) {
        const errors = sources.map(r => `${r.source}: ${r.error}`);
        if (!callsLeft(paid)) errors.push(ceilingNotice(paid)); // why the paid sources were not asked
        throw new BadRequestException(`Every source failed. ${errors.join(' | ')}`);
      }
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      search.details = {
        query: input.query,
        ...understood,
        sources,
        found: sources.reduce((n, r) => n + r.found, 0),
        added,
        skippedAreas,
        running: false,
        ...(failure ? { error: failure } : {}),
      };
      await this.activity.save(search);
    }
    const found = sources.reduce((n, r) => n + r.found, 0);
    const cut = !FREE_SOURCES.includes(choice) && !callsLeft(paid) && added < limit && !job?.stop;
    return { found, added, understood, sources, skippedAreas, ...(cut ? { notice: ceilingNotice(paid) } : {}) };
  }

  /** Everything already stored that a new listing could repeat: ids, websites, phones, names. */
  private async seenKeys(businessId: string): Promise<Set<string>> {
    const rows = await this.companies.find({
      where: { businessId },
      select: { externalId: true, domain: true, phone: true, name: true, industry: true },
    });
    const seen = new Set<string>();
    for (const r of rows) for (const k of this.keysOf(r)) seen.add(k);
    return seen;
  }

  private keysOf(c: Pick<SalesCompany, 'externalId' | 'domain' | 'phone' | 'name' | 'industry'>): string[] {
    return [
      c.externalId && `id:${c.externalId}`,
      c.domain && `domain:${c.domain}`,
      c.phone && `phone:${c.phone}`,
      // Same name in the same line of business: catches OSM vs Google copies with no phone or site.
      c.name && `name:${c.industry.toLowerCase()}:${nameKey(c.name)}`,
    ].filter((k): k is string => !!k);
  }

  private fetchListings(
    source: DiscoverSource,
    what: string,
    business: ReturnType<typeof parseBusiness>,
    place: Place,
    radiusKm: number,
    limit: number,
    paid: PaidCalls,
    signal?: AbortSignal,
  ): Promise<Listing[]> {
    switch (source) {
      case 'osm':
        return this.fromOsm(business, place, radiusKm, limit);
      case 'tomtom':
        return this.fromTomTom(what, place, radiusKm, limit, paid);
      case 'here':
        return this.fromHere(what, place, radiusKm, limit, paid);
      case 'foursquare':
        return this.fromFoursquare(what, place, radiusKm, limit, paid);
      case 'google':
        return this.fromGoogle(what, place, radiusKm, limit, paid);
      case 'gmaps':
        return this.fromGmaps(what, place, radiusKm, limit, signal);
      case 'serpapi':
        return this.fromSerpApi(what, place, radiusKm, limit, paid);
      case 'web':
        return this.fromWeb(what, place, limit, paid);
      case 'outscraper':
        return this.fromOutscraper(what, place, limit, paid);
      case 'apify':
        return this.fromApify(what, place, radiusKm, limit, paid);
    }
  }

  /** Saves listings not seen before (by id, website, phone or name); returns how many were new. */
  private async store(
    businessId: string,
    listings: Listing[],
    industry: string,
    place: Place,
    countryCode: string,
    seen: Set<string>,
    searchId: string | null,
    room: number,
    allLeads = false,
  ): Promise<number> {
    let added = 0;
    for (const l of listings) {
      if (added >= room) break; // the daily lead limit holds inside one batch too
      if (!l.name || !l.externalId) continue;
      const website = l.website.slice(0, 300);
      const draft = {
        businessId,
        name: l.name.slice(0, 200),
        website,
        domain: website ? domainOf(website) : '',
        phone: normalizePhone(l.phone, countryCode).slice(0, 20),
        industry,
        location: [l.street, l.city || place.label.split(',')[0]].filter(Boolean).join(', ').slice(0, 200),
        externalId: l.externalId.slice(0, 100),
        searchId,
      };
      const keys = this.keysOf(draft);
      if (keys.some(k => seen.has(k))) continue;
      keys.forEach(k => seen.add(k));
      const company = await this.companies.save(
        this.companies.create({
          ...draft,
          signals: website ? [] : [{ code: 'NO_WEBSITE', detail: 'Listed with no website' }],
          profiledAt: null,
        }),
      );
      added++;
      // No website to read, so the listing is all there is: a phone is enough to reach them.
      if (!website || allLeads) await this.ensureProspect(company, '', '');
    }
    return added;
  }

  private async fromOsm(
    business: ReturnType<typeof parseBusiness>,
    place: Place,
    radiusKm: number,
    limit: number,
  ): Promise<Listing[]> {
    const query = buildOverpassQuery(business, place.lat, place.lng, Math.round(radiusKm * 1000), limit);
    const elements = await this.overpass(query);
    return elements.map(el => {
      const t = el.tags ?? {};
      return {
        externalId: `osm:${el.type}/${el.id}`,
        name: t.name ?? '',
        website: t.website || t['contact:website'] || '',
        phone: t['contact:whatsapp'] || t.phone || t['contact:phone'] || '',
        street: t['addr:street'] ?? '',
        city: t['addr:city'] ?? '',
      };
    });
  }

  /**
   * Google Maps via the official Places API (Text Search). Results are kept inside a box around the
   * place, so any radius works. Google returns at most 60 per search (3 pages of 20).
   */
  private async fromGoogle(
    what: string,
    place: Place,
    radiusKm: number,
    limit: number,
    paid: PaidCalls,
  ): Promise<Listing[]> {
    const key = this.keyFor('GOOGLE_PLACES_API_KEY', 'Google Maps');
    const dLat = radiusKm / 111;
    const dLng = radiusKm / (111 * Math.max(Math.cos((place.lat * Math.PI) / 180), 0.01));
    const rect = {
      low: { latitude: Math.max(place.lat - dLat, -90), longitude: Math.max(place.lng - dLng, -180) },
      high: { latitude: Math.min(place.lat + dLat, 90), longitude: Math.min(place.lng + dLng, 180) },
    };
    const out: Listing[] = [];
    let pageToken: string | undefined;
    do {
      const body = await this.getJson<{ places?: GooglePlace[]; nextPageToken?: string }>(
        paid,
        'Google Maps',
        'https://places.googleapis.com/v1/places:searchText',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': key,
            'X-Goog-FieldMask':
              'places.id,places.displayName,places.formattedAddress,places.internationalPhoneNumber,places.nationalPhoneNumber,places.websiteUri,nextPageToken',
          },
          body: JSON.stringify({
            textQuery: what,
            regionCode: place.country,
            pageSize: 20,
            pageToken,
            locationRestriction: { rectangle: rect },
          }),
        },
        30_000,
      );
      for (const p of body.places ?? []) {
        out.push({
          externalId: `google:${p.id}`,
          name: p.displayName?.text ?? '',
          website: p.websiteUri ?? '',
          phone: p.internationalPhoneNumber || p.nationalPhoneNumber || '',
          street: p.formattedAddress ?? '',
          city: '',
        });
      }
      pageToken = body.nextPageToken;
    } while (pageToken && out.length < limit && callsLeft(paid));
    return out.slice(0, limit);
  }

  /** Reads websites of companies not profiled yet and turns each into a reachable prospect. */
  /** Google Maps through our own headless Chrome: no key; one search stops near Google's ~120 cap. */
  private async fromGmaps(
    what: string,
    place: Place,
    radiusKm: number,
    limit: number,
    signal?: AbortSignal,
  ): Promise<Listing[]> {
    const found = await searchGoogleMaps({
      signal,
      query: what,
      lat: place.lat,
      lng: place.lng,
      zoom: zoomFor(radiusKm),
      country: place.country,
      limit,
    });
    // Same id as the other Google sources, so one place found twice is stored once.
    return found.map(p => ({
      externalId: `google:${p.placeId}`,
      name: p.name,
      website: p.website,
      phone: p.phone,
      street: p.address,
      city: '',
    }));
  }

  async profilePending(businessId: string, countryCode: string, limit = 10): Promise<number> {
    const pending = await this.companies.find({
      where: { businessId, profiledAt: IsNull() },
      order: { createdAt: 'ASC' },
      take: limit,
    });
    const doNotContact = await loadDoNotContact(this.prospects, this.activity, businessId);
    for (const company of pending) {
      let email = '';
      let phone = '';
      if (company.website) {
        const html = (await this.fetchPage(company.website)) + (await this.fetchPage(this.contactUrl(company.website)));
        const read = readSignals(html, company.domain, countryCode);
        company.signals = [...company.signals.filter(s => s.code === 'NO_WEBSITE'), ...read.signals];
        email = read.email;
        phone = read.phone;
      }
      company.profiledAt = new Date();
      await this.companies.save(company);
      // Someone who opted out is not found anew just because another search lists their business again.
      if (!doNotContact({ phone: company.phone || phone, email })) await this.ensureProspect(company, email, phone);
    }
    return pending.length;
  }

  private async ensureProspect(company: SalesCompany, email: string, sitePhone: string): Promise<void> {
    const phone = company.phone || sitePhone;
    if (!phone && !email) return;
    // Also one added by hand, or by a search that listed the same business elsewhere: one person is one lead.
    const { businessId } = company;
    const existing = await this.prospects.findOne({
      where: [{ businessId, companyId: company.id }, ...samePerson({ businessId, phone, email })],
    });
    if (existing) return;
    const facts = company.signals.map(s => `${s.code}: ${s.detail}`).join('; ');
    await saveNewProspect(
      this.prospects,
      this.prospects.create({
        businessId: company.businessId,
        companyId: company.id,
        companyName: company.name,
        name: '',
        title: '',
        phone,
        email,
        status: 'found',
        source: `discover:${company.externalId.split(':')[0] || 'osm'}`,
        notes: [company.industry, company.location, company.website, facts].filter(Boolean).join(' | ').slice(0, 1000),
      }),
    );
  }

  private contactUrl(website: string): string {
    try {
      return new URL('/contact', website.startsWith('http') ? website : `https://${website}`).toString();
    } catch {
      return '';
    }
  }

  /** Fetches a public page through the SSRF guard; any failure just means no signals from it. */
  private async fetchPage(url: string): Promise<string> {
    if (!url) return '';
    const target = url.startsWith('http') ? url : `https://${url}`;
    try {
      return await withSafeFetch(
        target,
        { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' }, signal: AbortSignal.timeout(10_000) },
        async res => {
          if (!res.ok || !/html|xml|text/i.test(res.headers.get('content-type') ?? '')) return '';
          const text = await res.text();
          return text.slice(0, MAX_PAGE_BYTES);
        },
        { guard: isSsrfProtectionEnabled(), followRedirects: true },
      );
    } catch (err) {
      this.logger.debug(`Profile fetch failed for ${target}: ${err instanceof Error ? err.message : String(err)}`);
      return '';
    }
  }

  /** TomTom Search (2,500 free requests a day); 100 per page. */
  private async fromTomTom(
    what: string,
    place: Place,
    radiusKm: number,
    limit: number,
    paid: PaidCalls,
  ): Promise<Listing[]> {
    const key = this.keyFor('TOMTOM_API_KEY', 'TomTom');
    type Row = {
      id: string;
      poi?: { name?: string; phone?: string; url?: string; categories?: string[] };
      address?: { freeformAddress?: string; municipality?: string };
    };
    const out: Listing[] = [];
    for (let ofs = 0; out.length < limit && ofs < 1900 && (!ofs || callsLeft(paid)); ofs += 100) {
      const params = new URLSearchParams({
        key,
        lat: String(place.lat),
        lon: String(place.lng),
        radius: String(Math.round(radiusKm * 1000)),
        limit: '100',
        ofs: String(ofs),
        countrySet: place.country,
        idxSet: 'POI',
        language: 'en-GB',
      });
      const body = await this.getJson<{ results?: Row[] }>(
        paid,
        'TomTom',
        `https://api.tomtom.com/search/2/search/${encodeURIComponent(what)}.json?${params}`,
        {},
      );
      const rows = body.results ?? [];
      for (const r of rows) {
        out.push({
          externalId: `tomtom:${r.id}`,
          name: r.poi?.name ?? '',
          website: r.poi?.url ?? '',
          phone: r.poi?.phone ?? '',
          street: r.address?.freeformAddress ?? '',
          city: r.address?.municipality ?? '',
          kind: (r.poi?.categories ?? []).join(' '),
        });
      }
      if (rows.length < 100) break;
    }
    return out.slice(0, limit);
  }

  /** HERE Discover (free monthly allowance); one call, up to 100 results inside the circle. */
  private async fromHere(
    what: string,
    place: Place,
    radiusKm: number,
    limit: number,
    paid: PaidCalls,
  ): Promise<Listing[]> {
    const key = this.keyFor('HERE_API_KEY', 'HERE');
    type Row = {
      id: string;
      title?: string;
      categories?: Array<{ name?: string }>;
      address?: { label?: string; city?: string };
      contacts?: Array<{
        phone?: Array<{ value?: string }>;
        mobile?: Array<{ value?: string }>;
        www?: Array<{ value?: string }>;
      }>;
    };
    const params = new URLSearchParams({
      q: what,
      in: `circle:${place.lat},${place.lng};r=${Math.round(radiusKm * 1000)}`,
      limit: String(Math.min(limit, 100)),
      lang: 'en',
      apiKey: key,
    });
    const body = await this.getJson<{ items?: Row[] }>(
      paid,
      'HERE',
      `https://discover.search.hereapi.com/v1/discover?${params}`,
      {},
    );
    return (body.items ?? []).map(r => {
      const c = r.contacts?.[0];
      return {
        externalId: `here:${r.id}`,
        name: r.title ?? '',
        website: c?.www?.[0]?.value ?? '',
        phone: c?.mobile?.[0]?.value ?? c?.phone?.[0]?.value ?? '',
        street: r.address?.label ?? '',
        city: r.address?.city ?? '',
        kind: (r.categories ?? []).map(c => c.name ?? '').join(' '),
      };
    });
  }

  /** Foursquare Places (free monthly calls). Foursquare caps the radius at 100 km and a page at 50. */
  private async fromFoursquare(
    what: string,
    place: Place,
    radiusKm: number,
    limit: number,
    paid: PaidCalls,
  ): Promise<Listing[]> {
    const key = this.keyFor('FOURSQUARE_API_KEY', 'Foursquare');
    type Row = {
      fsq_place_id?: string;
      fsq_id?: string;
      name?: string;
      tel?: string;
      website?: string;
      location?: { formatted_address?: string; locality?: string };
    };
    const params = new URLSearchParams({
      query: what,
      ll: `${place.lat},${place.lng}`,
      radius: String(Math.min(Math.round(radiusKm * 1000), 100_000)),
      limit: String(Math.min(limit, 50)),
      fields: 'fsq_place_id,name,tel,website,location',
    });
    const body = await this.getJson<{ results?: Row[] }>(
      paid,
      'Foursquare',
      `https://places-api.foursquare.com/places/search?${params}`,
      { headers: { Authorization: `Bearer ${key}`, 'X-Places-Api-Version': '2025-06-17', Accept: 'application/json' } },
    );
    return (body.results ?? [])
      .filter(r => r.fsq_place_id || r.fsq_id)
      .map(r => ({
        externalId: `fsq:${r.fsq_place_id ?? r.fsq_id}`,
        name: r.name ?? '',
        website: r.website ?? '',
        phone: r.tel ?? '',
        street: r.location?.formatted_address ?? '',
        city: r.location?.locality ?? '',
      }));
  }

  /**
   * Plain Google web search through SerpApi: finds businesses with a website but no map listing.
   * Directory sites are dropped; each hit's website is read later for phone and email.
   */
  private async fromWeb(what: string, place: Place, limit: number, paid: PaidCalls): Promise<Listing[]> {
    const key = this.keyFor('SERPAPI_API_KEY', 'Web search (SerpApi)');
    const city = place.label.split(',')[0];
    const out: Listing[] = [];
    const domains = new Set<string>();
    for (let start = 0; out.length < limit && start < 100 && (!start || callsLeft(paid)); start += 10) {
      const params = new URLSearchParams({
        engine: 'google',
        q: `"${what}" "${city}" contact`,
        gl: place.country.toLowerCase(),
        hl: 'en',
        start: String(start),
        api_key: key,
      });
      const body = await this.getJson<{ organic_results?: Array<{ link?: string; title?: string; snippet?: string }> }>(
        paid,
        'Web search',
        `https://serpapi.com/search.json?${params}`,
        {},
      );
      const rows = body.organic_results ?? [];
      for (const r of rows) {
        const domain = r.link ? domainOf(r.link) : '';
        if (!domain || DIRECTORY_SITES.test(domain) || domains.has(domain)) continue;
        domains.add(domain);
        out.push({
          externalId: `web:${domain}`,
          name: (r.title ?? domain).split(/\s[|\-–—:]\s/)[0].trim(),
          website: `https://${domain}`,
          phone: /(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}/.exec(r.snippet ?? '')?.[0] ?? '',
          street: '',
          city,
        });
      }
      if (rows.length < 10) break;
    }
    return out.slice(0, limit);
  }

  /** Google Maps through SerpApi (100 free searches a month); up to 120 results in pages of 20. */
  private async fromSerpApi(
    what: string,
    place: Place,
    radiusKm: number,
    limit: number,
    paid: PaidCalls,
  ): Promise<Listing[]> {
    const key = this.keyFor('SERPAPI_API_KEY', 'SerpApi');
    const out: Listing[] = [];
    for (let start = 0; out.length < limit && start < 120 && (!start || callsLeft(paid)); start += 20) {
      const params = new URLSearchParams({
        engine: 'google_maps',
        type: 'search',
        q: what,
        ll: `@${place.lat},${place.lng},${zoomFor(radiusKm)}z`,
        hl: 'en',
        gl: place.country.toLowerCase(),
        start: String(start),
        api_key: key,
      });
      const body = await this.getJson<{ local_results?: Array<Record<string, string | undefined>> }>(
        paid,
        'SerpApi',
        `https://serpapi.com/search.json?${params}`,
        {},
      );
      const rows = body.local_results ?? [];
      for (const r of rows) {
        const id = r.place_id || r.data_id;
        if (!id) continue;
        out.push({
          externalId: `google:${id}`,
          name: r.title ?? '',
          website: r.website ?? '',
          phone: r.phone ?? '',
          street: r.address ?? '',
          city: '',
        });
      }
      if (rows.length < 20) break;
    }
    return out.slice(0, limit);
  }

  /**
   * Google Maps through Outscraper (free monthly records).
   * shortcut: searches "<what>, <place>" and ignores the radius; Outscraper has no radius filter.
   */
  private async fromOutscraper(what: string, place: Place, limit: number, paid: PaidCalls): Promise<Listing[]> {
    const key = this.keyFor('OUTSCRAPER_API_KEY', 'Outscraper');
    limit = Math.min(limit, callsLeft(paid) * RESULTS_PER_CALL);
    const params = new URLSearchParams({
      query: `${what}, ${place.label}`,
      limit: String(limit),
      async: 'false',
      language: 'en',
      region: place.country,
    });
    const body = await this.getJson<{ data?: Array<Array<Record<string, string | undefined>>> }>(
      paid,
      'Outscraper',
      `https://api.app.outscraper.com/maps/search-v3?${params}`,
      { headers: { 'X-API-KEY': key } },
      300_000,
      Math.ceil(limit / RESULTS_PER_CALL),
    );
    return (body.data ?? [])
      .flat()
      .filter(r => r.place_id)
      .map(r => ({
        externalId: `google:${r.place_id}`,
        name: r.name ?? '',
        website: r.site ?? r.website ?? '',
        phone: r.phone ?? '',
        street: r.full_address ?? r.address ?? '',
        city: r.city ?? '',
      }));
  }

  /** Google Maps through Apify's Google Maps Scraper ($5 free credit a month). */
  private async fromApify(
    what: string,
    place: Place,
    radiusKm: number,
    limit: number,
    paid: PaidCalls,
  ): Promise<Listing[]> {
    const key = this.keyFor('APIFY_TOKEN', 'Apify');
    limit = Math.min(limit, callsLeft(paid) * RESULTS_PER_CALL);
    const rows = await this.getJson<Array<Record<string, string | undefined>>>(
      paid,
      'Apify',
      'https://api.apify.com/v2/acts/compass~crawler-google-places/run-sync-get-dataset-items?timeout=280',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          searchStringsArray: [what],
          customGeolocation: { type: 'Point', coordinates: [place.lng, place.lat], radiusKm },
          maxCrawledPlacesPerSearch: limit,
          language: 'en',
          skipClosedPlaces: true,
        }),
      },
      300_000,
      Math.ceil(limit / RESULTS_PER_CALL),
    );
    return (Array.isArray(rows) ? rows : [])
      .filter(r => r.placeId)
      .map(r => ({
        externalId: `google:${r.placeId}`,
        name: r.title ?? '',
        website: r.website ?? '',
        phone: r.phone ?? r.phoneUnformatted ?? '',
        street: r.address ?? '',
        city: r.city ?? '',
      }));
  }

  private keyFor(env: string, label: string): string {
    const key = process.env[env];
    if (!key) throw new BadRequestException(`${label} is not set up: add ${env} on the server.`);
    return key;
  }

  /** JSON from a paid API, counted in `paid`; any error (bad key, out of quota) becomes a readable message. */
  private async getJson<T>(
    paid: PaidCalls,
    label: string,
    url: string,
    init: RequestInit,
    timeoutMs = 60_000,
    calls = 1,
  ): Promise<T> {
    if (!calls || callsLeft(paid) < calls) throw new BadRequestException(ceilingNotice(paid));
    paid.calls += calls;
    paid.today.calls += calls;
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new BadRequestException(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const e = body?.error ?? body?.errorMessage;
    if (!res.ok || (e && !Array.isArray(body))) {
      const msg = typeof e === 'string' ? e : ((e as { message?: string })?.message ?? `HTTP ${res.status}`);
      throw new BadRequestException(`${label}: ${msg}`);
    }
    paid.answered = true;
    return body as T;
  }

  /** Per country: parent id ('' = states) -> its areas. Filled from the disk cache, then live. */
  private readonly regionTrees = new Map<string, Record<string, Region[]>>();
  private readonly regionsInFlight = new Map<string, Promise<Region[]>>();

  /**
   * The areas one level below `parent` (an `r<id>` from an earlier call), or a country's states when no
   * parent is given. Below the smallest boundary come its cities, towns, suburbs and villages.
   * A list picked before answers at once; only a list never seen before goes to Overpass.
   */
  async regions(country: string, parent?: string): Promise<Region[]> {
    const cc = country.toUpperCase();
    const tree = this.regionTree(cc);
    const key = parent ?? '';
    if (tree[key]) return tree[key];
    // Two people opening the same list share one Overpass query.
    const flightKey = `${cc}:${key}`;
    let flight = this.regionsInFlight.get(flightKey);
    if (!flight) {
      flight = this.fetchRegions(cc, parent)
        .then(found => {
          found.sort((x, y) => x.name.localeCompare(y.name));
          tree[key] = found;
          this.saveRegionTree(cc, tree);
          return found;
        })
        .finally(() => this.regionsInFlight.delete(flightKey));
      this.regionsInFlight.set(flightKey, flight);
    }
    return flight;
  }

  private async fetchRegions(cc: string, parent?: string): Promise<Region[]> {
    if (parent) return this.childRegions(Number(parent.slice(1)));
    // States/provinces carry an ISO 3166-2 code like IN-GJ; a tag search is much faster than an area query.
    const els = await this.overpass(
      `[out:json][timeout:90];rel["boundary"="administrative"]["admin_level"~"^[345]$"]["ISO3166-2"~"^${cc}-"];out tags bb;`,
    );
    return this.topLevel(els.map(regionOf).filter((r): r is Region => !!r));
  }

  /** The lists of this country fetched earlier, read from disk once. */
  private regionTree(cc: string): Record<string, Region[]> {
    let tree = this.regionTrees.get(cc);
    if (tree) return tree;
    tree = this.readJson(this.regionCacheFile(cc));
    this.regionTrees.set(cc, tree);
    return tree;
  }

  private regionCacheFile(cc: string): string {
    return path.join(REGION_CACHE_DIR, `${cc}.json`);
  }

  private readJson(file: string): Record<string, Region[]> {
    try {
      return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, Region[]>) : {};
    } catch (err) {
      this.logger.warn(`Ignoring unreadable region file ${file}: ${err instanceof Error ? err.message : String(err)}`);
      return {};
    }
  }

  private saveRegionTree(cc: string, tree: Record<string, Region[]>): void {
    try {
      mkdirSync(REGION_CACHE_DIR, { recursive: true });
      writeFileSync(this.regionCacheFile(cc), JSON.stringify(tree));
    } catch (err) {
      // Only a cache: the next request simply asks Overpass again.
      this.logger.warn(`Could not save region cache: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Keeps only the highest admin level present (states, not their districts that also carry codes). */
  private topLevel(regions: Region[]): Region[] {
    const level = Math.min(...regions.map(r => r.level));
    return regions.filter(r => r.level === level);
  }

  private async childRegions(id: number): Promise<Region[]> {
    const [parent] = await this.overpass(`[out:json][timeout:60];rel(${id});out tags bb;`);
    if (!parent?.bounds) return [];
    const parentLevel = Number(parent.tags?.admin_level) || 2;
    // The parent's own list of sub-areas, when mappers filled it in.
    const subs = await this.overpass(
      `[out:json][timeout:60];rel(${id});rel(r:"subarea")["boundary"="administrative"];out tags bb;`,
    ).catch(() => [] as OverpassElement[]); // the area query below covers it
    let children = subs.map(regionOf).filter((r): r is Region => !!r && r.level > parentLevel);
    if (!children.length) {
      const levels = [1, 2, 3, 4].map(n => parentLevel + n).filter(l => l <= 10);
      const els = levels.length
        ? await this.overpass(
            `[out:json][timeout:90];rel(${id});map_to_area->.a;` +
              `rel(area.a)["boundary"="administrative"]["admin_level"~"^(${levels.join('|')})$"];out tags bb;`,
          )
        : [];
      // An area query also returns neighbours that share a border; keep areas mostly inside the parent.
      children = els
        .filter(el => el.id !== id && el.bounds && boxOverlap(el.bounds, parent.bounds!) >= 0.6)
        .map(regionOf)
        .filter((r): r is Region => !!r);
    }
    if (children.length) return this.topLevel(children);
    // Smallest boundary reached: list the places inside it.
    const nodes = await this.overpass(
      `[out:json][timeout:90];rel(${id});map_to_area->.a;` +
        `node(area.a)["place"~"^(city|town|suburb|quarter|neighbourhood|village)$"]["name"];out tags;`,
    );
    return nodes
      .filter(n => n.lat !== undefined && n.lon !== undefined)
      .map(n => ({
        id: `n${n.id}`,
        name: n.tags?.['name:en'] || n.tags?.name || '',
        level: 99,
        lat: n.lat!,
        lng: n.lon!,
        radiusKm: PLACE_RADIUS_KM[n.tags?.place ?? ''] ?? 2,
      }));
  }

  /**
   * Separates the business from the place. "X in/near/at Y" and "X, Y" split there; otherwise the
   * longest tail of the query (up to 3 words) that is a real place in the country is the place.
   */
  private async splitQuery(query: string, country: string, location?: string): Promise<{ what: string; place: Place }> {
    const explicit = explicitSplit(query);
    if (explicit) return { what: explicit.what, place: await this.geocode(explicit.where, country) };
    const tokens = tokenize(query);
    for (let n = Math.min(3, tokens.length - 1); n >= 1; n--) {
      const place = await this.findPlace(tokens.slice(-n).join(' '), country);
      if (place) return { what: tokens.slice(0, -n).join(' '), place };
    }
    if (await this.findPlace(query, country)) {
      throw new BadRequestException(`Add what kind of business to find, e.g. "insurance agent ${query.trim()}"`);
    }
    if (location?.trim()) return { what: query, place: await this.geocode(location, country) };
    throw new BadRequestException(`Add a city or area (or pick a location), e.g. "${query} ahmedabad"`);
  }

  private async geocode(text: string, country: string): Promise<Place> {
    const coords = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text);
    if (coords) {
      const [lat, lng] = [Number(coords[1]), Number(coords[2])];
      if (Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new BadRequestException('Those are not valid coordinates');
      return { lat, lng, label: `${lat}, ${lng}`, country };
    }
    const place = await this.findPlace(text, country);
    if (!place) throw new BadRequestException(`Could not find "${text}" in ${country}`);
    return place;
  }

  /**
   * A city/area/district in the country matching `text`, typo-tolerant (Photon), with Nominatim as backup.
   * Every typed word must resemble the place's name, city, district or state, so "agent ahmedabad"
   * is not mistaken for a shop called "Agent".
   */
  private async findPlace(text: string, country: string): Promise<Place | null> {
    const key = text.trim().toLowerCase();
    if (!key) return null;
    const cacheKey = `${country}:${key}`;
    const cached = this.geoCache.get(cacheKey);
    if (cached) return cached;
    const typed = tokenize(key);
    const resembles = (known: string[]) => typed.every(t => known.some(k => closeEnough(t, k)));
    let place: Place | null = null;
    // A pincode must match exactly: fuzzy matching would land 380016 on 380015.
    if (/^\d{3,10}$/.test(key)) {
      place = await this.findPostcode(key, country);
      if (place) this.geoCache.set(cacheKey, place);
      return place;
    }
    try {
      const url = `https://photon.komoot.io/api/?limit=15&lang=en&q=${encodeURIComponent(key)}`;
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) this.logger.warn(`Photon lookup refused: HTTP ${res.status}`);
      const body = res.ok ? ((await res.json()) as { features?: PhotonFeature[] }) : {};
      const hit = (body.features ?? []).find(f => {
        const p = f.properties;
        if (p.countrycode?.toUpperCase() !== country || !PLACE_KEYS.has(p.osm_key)) return false;
        return resembles(tokenize([p.name, p.city, p.district, p.county, p.state].filter(Boolean).join(' ')));
      });
      if (hit) {
        const p = hit.properties;
        const label = [...new Set([p.name, p.city, p.state].filter(Boolean))].join(', ');
        place = { lng: hit.geometry.coordinates[0], lat: hit.geometry.coordinates[1], label, country };
      }
    } catch (err) {
      this.logger.warn(`Photon lookup failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!place) {
      try {
        const res = await fetch(
          `https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=${country.toLowerCase()}&q=${encodeURIComponent(key)}`,
          { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(15_000) },
        );
        if (!res.ok) this.logger.warn(`Nominatim lookup refused: HTTP ${res.status}`);
        const rows = res.ok
          ? ((await res.json()) as Array<{ lat: string; lon: string; display_name: string; class?: string }>)
          : [];
        // Places only, as with Photon: "agent" must never land on an office called "... Agent".
        const row = rows.find(r => PLACE_KEYS.has(r.class ?? '') && resembles(tokenize(r.display_name)));
        if (row) {
          const label = row.display_name.split(',').slice(0, 2).join(',');
          place = { lat: Number(row.lat), lng: Number(row.lon), label, country };
        }
      } catch (err) {
        this.logger.warn(`Nominatim lookup failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    // Last resort: Photon and Nominatim often refuse shared cloud IPs. Open-Meteo (GeoNames) knows towns, not areas.
    if (!place) {
      try {
        const res = await fetch(
          `https://geocoding-api.open-meteo.com/v1/search?count=10&language=en&countryCode=${country}&name=${encodeURIComponent(key)}`,
          { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(15_000) },
        );
        const body = res.ok
          ? ((await res.json()) as {
              results?: Array<{ name: string; latitude: number; longitude: number; admin1?: string; admin2?: string }>;
            })
          : {};
        const hit = (body.results ?? []).find(r =>
          resembles(tokenize([r.name, r.admin2, r.admin1].filter(Boolean).join(' '))),
        );
        if (hit) {
          const label = [hit.name, hit.admin1].filter(Boolean).join(', ');
          place = { lat: hit.latitude, lng: hit.longitude, label, country };
        }
      } catch (err) {
        this.logger.warn(`Open-Meteo lookup failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (place) this.geoCache.set(cacheKey, place);
    return place;
  }

  /** The area of a postal code (pincode/ZIP), sized by its boundary, or null. Photon first, Nominatim as backup. */
  private async findPostcode(code: string, country: string): Promise<Place | null> {
    try {
      const url = `https://photon.komoot.io/api/?limit=15&q=${encodeURIComponent(code)}`;
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(15_000) });
      const body = res.ok ? ((await res.json()) as { features?: PhotonFeature[] }) : {};
      const hit = (body.features ?? []).find(
        f =>
          f.properties.countrycode?.toUpperCase() === country &&
          f.properties.osm_value === 'postcode' &&
          f.properties.name?.replace(/\s/g, '') === code,
      );
      if (hit) {
        const p = hit.properties;
        const e = p.extent;
        return {
          lng: hit.geometry.coordinates[0],
          lat: hit.geometry.coordinates[1],
          label: [code, p.county ?? p.district ?? p.city, p.state].filter(Boolean).join(', '),
          country,
          radiusKm: e ? boxRadiusKm(e[3], e[1], e[0], e[2]) : 3,
        };
      }
    } catch (err) {
      this.logger.warn(`Photon pincode lookup failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=${country.toLowerCase()}&postalcode=${encodeURIComponent(code)}`,
        { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(15_000) },
      );
      const rows = res.ok
        ? ((await res.json()) as Array<{ lat: string; lon: string; display_name: string; boundingbox?: string[] }>)
        : [];
      const row = rows[0];
      if (row) {
        const b = row.boundingbox?.map(Number);
        return {
          lat: Number(row.lat),
          lng: Number(row.lon),
          label: row.display_name.split(',').slice(0, 3).join(','),
          country,
          radiusKm: b?.length === 4 ? boxRadiusKm(b[0], b[1], b[2], b[3]) : 3,
        };
      }
    } catch (err) {
      this.logger.warn(`Nominatim pincode lookup failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return null;
  }

  /**
   * Asks every mirror at once and takes the first answer; public Overpass servers are often slow, busy
   * or rate-limiting (429), so a round where all of them fail is retried once after a short wait.
   */
  private async overpass(query: string): Promise<OverpassElement[]> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.overpassRound(query);
      } catch (err) {
        const reasons = err instanceof AggregateError ? err.errors.map(e => (e as Error).message) : [String(err)];
        this.logger.warn(`Overpass attempt ${attempt} failed: ${reasons.join('; ')}`);
        if (attempt >= 2) {
          throw new BadRequestException(
            'OpenStreetMap is busy right now. Try again in a minute or use a smaller radius.',
          );
        }
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    }
  }

  private async overpassRound(query: string): Promise<OverpassElement[]> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 75_000);
    try {
      return await Promise.any(
        OVERPASS_MIRRORS.map(async mirror => {
          const res = await fetch(mirror, {
            method: 'POST',
            headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `data=${encodeURIComponent(query)}`,
            signal: abort.signal,
          });
          if (!res.ok) throw new Error(`${new URL(mirror).host} answered ${res.status}`);
          const body = (await res.json()) as { elements?: OverpassElement[]; remark?: string };
          // A timed-out query comes back as 200 with a remark and partial or no data.
          if (body.remark && /runtime error|timed out|out of memory/i.test(body.remark)) {
            throw new Error(`${new URL(mirror).host}: ${body.remark}`);
          }
          return body.elements ?? [];
        }),
      );
    } finally {
      clearTimeout(timer);
      abort.abort(); // stop the slower mirrors
    }
  }
}
