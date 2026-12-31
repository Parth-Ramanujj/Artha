import type { InstagramFollower } from '../../types/instagram';

/** Large accounts get followers_1, followers_2 and so on; "following" in the same folder is another list. */
const FOLLOWERS_FILE = /(^|\/)followers[^/]*\.(json|html)$/i;
const USERNAME = /^[\w.]+$/;
/** In the HTML version each follower is a link, with the date in the next block. */
const HTML_ENTRY =
  /<a[^>]+href="https?:\/\/(?:www\.)?instagram\.com\/(?:_u\/)?([\w.]+)\/?"[^>]*>[^<]*<\/a>(?:\s*<\/div>\s*<div[^>]*>([^<]*))?/g;

const NOT_FOLLOWERS =
  'There is no followers list in this file. Choose the ZIP from Instagram, or followers_1.json or followers_1.html from inside it.';
const DAMAGED = 'This file cannot be read. Download it from Instagram again, or unzip it and choose followers_1.json.';

/** The accounts in Instagram's own export of a followers list, newest first. Nothing leaves the browser. */
export async function readFollowers(files: File[]): Promise<InstagramFollower[]> {
  const lists: string[] = [];
  const people = new Map<string, InstagramFollower>();
  try {
    for (const file of files) {
      if (/\.zip$/i.test(file.name)) lists.push(...(await listsInZip(file)));
      else if (FOLLOWERS_FILE.test(file.name)) lists.push(await file.text());
    }
    for (const list of lists)
      for (const [username, at] of list.trimStart().startsWith('<') ? fromHtml(list) : fromJson(list)) {
        if (!username || !USERNAME.test(username)) continue;
        const followed_at = at && !Number.isNaN(at.getTime()) ? at.toISOString() : null;
        people.set(username, { username, followed_at, link: `https://www.instagram.com/${username}/` });
      }
  } catch {
    throw new Error(DAMAGED);
  }
  if (!lists.length) throw new Error(NOT_FOLLOWERS);
  return [...people.values()].sort((a, b) => (b.followed_at ?? '').localeCompare(a.followed_at ?? ''));
}

type Found = [username: string | undefined, at: Date | null];

function fromHtml(html: string): Found[] {
  return [...html.matchAll(HTML_ENTRY)].map(([, username, at]) => [username, at ? new Date(at) : null]);
}

function fromJson(json: string): Found[] {
  type Entry = { title?: string; string_list_data?: Array<{ value?: string; href?: string; timestamp?: number }> };
  const data = JSON.parse(json) as Entry[] | { relationships_followers: Entry[] };
  return (Array.isArray(data) ? data : data.relationships_followers).map(entry => {
    const about = entry.string_list_data?.[0];
    const username = about?.value || entry.title || about?.href?.split('/').filter(Boolean).pop();
    return [username, about?.timestamp ? new Date(about.timestamp * 1000) : null];
  });
}

/** Reads only the followers files, by the ZIP's own index: a full Instagram export can be gigabytes of photos. */
async function listsInZip(zip: Blob): Promise<string[]> {
  const read = async (from: number, to: number) => new DataView(await zip.slice(from, to).arrayBuffer());
  const tail = await read(Math.max(0, zip.size - 65_557), zip.size);
  let end = tail.byteLength - 22;
  while (tail.getUint32(end, true) !== 0x06054b50) end--;
  const indexAt = tail.getUint32(end + 16, true);
  // shortcut: no ZIP64, so an export over 4 GB must be unzipped first; the message says so.
  const index = await read(indexAt, indexAt + tail.getUint32(end + 12, true));
  const lists: string[] = [];
  for (let at = 0; at < index.byteLength;) {
    if (index.getUint32(at, true) !== 0x02014b50) throw new Error('Not a ZIP index');
    const [method, nameLength] = [index.getUint16(at + 10, true), index.getUint16(at + 28, true)];
    const [packed, header] = [index.getUint32(at + 20, true), index.getUint32(at + 42, true)];
    const name = new TextDecoder().decode(new Uint8Array(index.buffer, at + 46, nameLength));
    at += 46 + nameLength + index.getUint16(at + 30, true) + index.getUint16(at + 32, true);
    if (!FOLLOWERS_FILE.test(name)) continue;
    const local = await read(header, header + 30);
    const start = header + 30 + local.getUint16(26, true) + local.getUint16(28, true);
    const body = zip.slice(start, start + packed);
    const plain = method === 8 ? body.stream().pipeThrough(new DecompressionStream('deflate-raw')) : body;
    lists.push(await new Response(plain).text());
  }
  return lists;
}
