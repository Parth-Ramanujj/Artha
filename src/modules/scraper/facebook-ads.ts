import { HttpException, HttpStatus, ServiceUnavailableException } from '@nestjs/common';
import { createLogger } from '../../common/services/logger.service';
import { num, str } from './meta-read';

const logger = createLogger('FacebookAds');
const TIMEOUT_MS = 45_000;

type Item = Record<string, unknown>;

interface AdsAnswer {
  ads?: Item[];
  error?: string;
  serpapi_pagination?: { next_page_token?: string };
}

/** A text of the ad; one made from a product list keeps its "{{product.name}}" and says it on the cards. */
const words = (ad: Item, card: Item, key: string) => {
  const own = str(ad[key]);
  return own && !own.includes('{{') ? own : (str(card[key]) ?? own);
};

const adView = (ad: Item) => {
  const card = (ad.cards as Item[] | undefined)?.[0] ?? {};
  const image = (ad.images as Item[] | undefined)?.[0] ?? card;
  const video = (ad.videos as Item[] | undefined)?.[0] ?? card;
  return {
    id: str(ad.ad_archive_id) ?? '',
    account: str(ad.page_name) ?? '',
    account_id: str(ad.page_id) ?? '',
    account_link: str(ad.page_profile_link),
    account_picture: str(ad.page_profile_picture),
    /** The brand this account is paid to advertise; such ads are in the brand's own list too. */
    partner: str((ad.branded_content as Item | undefined)?.page_name),
    started_at: str(ad.start_date),
    platforms: ((ad.publisher_platforms as string[] | undefined) ?? []).join(', '),
    /** How many ads use this same picture and text. */
    copies: num(ad.collation_count) ?? 1,
    title: words(ad, card, 'title'),
    text: words(ad, card, 'body'),
    button: words(ad, card, 'call_to_action'),
    goes_to: words(ad, card, 'link'),
    picture: str(image.resized_image) ?? str(image.original_image) ?? str(video.video_preview_image),
    video: str(video.video_sd) ?? str(video.video_hd),
    link: str(ad.details_link),
  };
};

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');

/** The account called `name`, or with that name in its address; the one with the most likes when there are several. */
function accountOf(ads: Item[], name: string): { id: string; name: string } | null {
  const wanted = plain(name);
  const address = (ad: Item) => (str(ad.page_profile_link) ?? '').split('/').filter(Boolean).at(-1) ?? '';
  const [best] = ads
    .filter(ad => str(ad.page_id) && [str(ad.page_name) ?? '', address(ad)].some(n => plain(n) === wanted))
    .sort((a, b) => (num(b.page_likes) ?? 0) - (num(a.page_likes) ?? 0));
  return best ? { id: str(best.page_id) ?? '', name: str(best.page_name) ?? '' } : null;
}

/**
 * The ads now running in India on Facebook, Instagram and Meta's other apps. Meta's own API leaves these out, so they
 * come from SerpApi, a paid service that reads Meta's Ad Library. Meta's terms on such data:
 * https://www.facebook.com/legal/automated_data_collection_terms
 * Nothing is stored.
 *
 * `who` is a Page's number, for only its ads, or a name. A name finds every ad with it in the text, so when one of the
 * advertisers has that name, a second search brings only that account's. `cursor` goes on with the same `who`.
 */
export async function facebookAds(who: string, cursor?: string) {
  const byId = /^\d{5,25}$/.test(who);
  const found = await search({
    ...(byId ? { page_id: who } : { q: who, search_type: 'keyword_exact_phrase' }),
    ...(cursor && { next_page_token: cursor }),
  });
  const account = byId || cursor ? null : accountOf(found.ads ?? [], who);
  const shown = account ? await search({ page_id: account.id }) : found;
  return {
    account,
    ads: (shown.ads ?? []).map(adView),
    next_cursor: shown.serpapi_pagination?.next_page_token ?? null,
  };
}

async function search(params: Record<string, string>): Promise<AdsAnswer> {
  const key = process.env.SERPAPI_API_KEY?.trim();
  if (!key)
    throw new ServiceUnavailableException(
      'Ads are not set up yet. They need a key from serpapi.com, saved on the server as SERPAPI_API_KEY.',
    );
  const query = new URLSearchParams({ engine: 'meta_ad_library', country: 'IN', ...params, api_key: key });
  let status: number;
  let body: AdsAnswer;
  try {
    // The address holds the key, so it is never logged or shown.
    const res = await fetch(`https://serpapi.com/search.json?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    status = res.status;
    body = (await res.json()) as AdsAnswer;
  } catch (err) {
    logger.warn(`SerpApi did not answer: ${err instanceof Error ? err.message : String(err)}`);
    throw new ServiceUnavailableException('SerpApi did not answer. Try again in a minute.');
  }
  // "Nothing found" is an error text with status 200.
  if (status === 200 && (!body.error || /returned any results/i.test(body.error))) return body;
  logger.warn(`SerpApi answered ${status}: ${(body.error ?? '').replaceAll(key, '***')}`);
  if (status === 401)
    throw new ServiceUnavailableException('SerpApi does not accept the key. Check SERPAPI_API_KEY on the server.');
  if (status === 429)
    throw new HttpException(
      'The SerpApi searches are used up for this hour or this month. See serpapi.com/dashboard.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  throw new ServiceUnavailableException('SerpApi could not read the ads. Try again in a minute.');
}
