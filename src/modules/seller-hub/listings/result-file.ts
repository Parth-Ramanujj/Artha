import { BadRequestException } from '@nestjs/common';
import { guessField } from './listing-fields';

const HEADING_ROWS = 20;
const MAX_REASON = 500;
const MAX_ID = 80;

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
const list = (text: string) => text.split(',').map(plain);

/** In the order they are looked for: a file can have more than one of them. */
const STATUS = list(
  'listing status,qc status,catalog status,product status,approval status,upload status,live status,status,result',
);
const REASON = list(
  'rejection reason,reason for rejection,qc reason,error reason,failure reason,status reason,error message,error description,error details,reason,error,errors,qc remarks,remarks,remark,comments,message',
);
const LISTING_ID = list(
  'asin,fsn,flipkart serial number,listing id,marketplace id,style id,catalog id,product id,item id,article id',
);

export type Outcome = 'live' | 'rejected' | 'waiting';
const OUTCOMES = new Map<string, Outcome>([
  ...list(
    'live,active,activated,approved,accepted,published,listed,success,successful,successfully,passed,pass,ok,complete,completed,qc passed,qc pass,qc approved',
  ).map(w => [w, 'live'] as const),
  ...list(
    'rejected,reject,failed,fail,failure,error,errors,declined,disapproved,not approved,invalid,blocked,suppressed,unsuccessful,qc failed,qc fail,qc rejected,qc error',
  ).map(w => [w, 'rejected'] as const),
  ...list(
    'pending,submitted,processing,in progress,in process,under review,in review,queued,qc pending,qc in progress,qc under review',
  ).map(w => [w, 'waiting'] as const),
]);

export interface ListingResult {
  outcome: Outcome;
  reason: string | null;
  channelListingId: string | null;
}

export interface ResultFile {
  /** SKU code → what the marketplace said. */
  results: Map<string, ListingResult>;
  /** Words in the status column we do not know, with how many rows have them. */
  unknownWords: { word: string; rows: number }[];
  /** The headings that were used. */
  columns: { sku: string; status: string; reason: string | null; channelListingId: string | null };
}

/** Reads the file in which a marketplace answers for each SKU. */
export function readResults(rows: string[][]): ResultFile {
  const find = (headings: string[], names: string[]) => {
    const texts = headings.map(plain);
    return names.map(n => texts.indexOf(n)).find(at => at >= 0) ?? -1;
  };
  const headerAt = rows
    .slice(0, HEADING_ROWS)
    .findIndex(r => r.some(h => guessField(h) === 'sku') && find(r, STATUS) >= 0);
  if (headerAt < 0)
    throw new BadRequestException('The file needs a heading "SKU" and a heading "Status" in one of its first 20 rows');
  const headings = rows[headerAt];
  const at = {
    sku: headings.findIndex(h => guessField(h) === 'sku'),
    status: find(headings, STATUS),
    reason: find(headings, REASON),
    id: find(headings, LISTING_ID),
  };

  const results = new Map<string, ListingResult>();
  const unknown = new Map<string, number>();
  for (const row of rows.slice(headerAt + 1)) {
    const cell = (column: number) => (column < 0 ? '' : (row[column] ?? '').trim());
    const sku = cell(at.sku);
    if (!sku) continue;
    const word = cell(at.status);
    const outcome = OUTCOMES.get(plain(word));
    if (!outcome) {
      const shown = word.slice(0, 60) || '(empty)';
      unknown.set(shown, (unknown.get(shown) ?? 0) + 1);
      continue;
    }
    const before = results.get(sku);
    // One line for each error: the SKU is rejected as soon as one of its lines says so.
    const rejected = outcome === 'rejected' || before?.outcome === 'rejected';
    const reasons = [before?.reason, outcome === 'rejected' ? cell(at.reason) : null].filter(Boolean);
    results.set(sku, {
      outcome: rejected ? 'rejected' : outcome,
      reason: [...new Set(reasons)].join('; ').slice(0, MAX_REASON) || null,
      channelListingId: cell(at.id).slice(0, MAX_ID) || before?.channelListingId || null,
    });
  }
  const heading = (column: number) => (column < 0 ? null : headings[column].trim());
  return {
    results,
    unknownWords: [...unknown].map(([word, n]) => ({ word, rows: n })),
    columns: {
      sku: heading(at.sku)!,
      status: heading(at.status)!,
      reason: heading(at.reason),
      channelListingId: heading(at.id),
    },
  };
}
