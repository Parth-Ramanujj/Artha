import type { CheerioAPI } from 'cheerio';
import { isTag, isText } from 'domhandler';
import type { Element } from 'domhandler';

/**
 * Selectors that survive a redesign, after Scrapling's adaptive elements: when a selector matches, the
 * element's fingerprint is kept; when the site later changes and the selector finds nothing, the
 * element that looks most like the fingerprint is used instead.
 */
export interface Fingerprint {
  tag: string;
  text: string;
  attrs: Record<string, string>;
  /** Tag names from <html> down to the element. */
  path: string[];
  parent: { tag: string; attrs: Record<string, string>; text: string } | null;
  siblings: string[];
  children: string[];
}

const TEXT_CAP = 120;
/** Neighbours compared per element: comparing two lists costs length × length, for every candidate. */
const LIST_CAP = 50;
/** Below this the "closest" element is a guess, not the same element. */
export const RELOCATE_MIN_SCORE = 0.55;

const kids = (el: Element): Element[] => el.children.filter(isTag);
/** The element's own words, not its descendants': what tells one container from another. */
const ownText = (el: Element) =>
  el.children
    .map(c => (isText(c) ? c.data : ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, TEXT_CAP);

function pathOf(el: Element): string[] {
  const path: string[] = [];
  for (let n = el as Element['parent']; n && isTag(n); n = n.parent) path.unshift(n.name);
  return path;
}

export function fingerprint(el: Element): Fingerprint {
  const parent = el.parent && isTag(el.parent) ? el.parent : null;
  const names = (els: Element[]) => els.slice(0, LIST_CAP).map(k => k.name);
  return {
    tag: el.name,
    text: ownText(el),
    attrs: { ...el.attribs },
    path: pathOf(el),
    parent: parent ? { tag: parent.name, attrs: { ...parent.attribs }, text: ownText(parent) } : null,
    siblings: parent ? names(kids(parent).filter(k => k !== el)) : [],
    children: names(kids(el)),
  };
}

/** How alike two sequences are, 0..1 (twice the longest common subsequence over both lengths, as difflib's ratio). */
export function ratio<T>(a: ArrayLike<T>, b: ArrayLike<T>): number {
  if (!a.length && !b.length) return 1;
  if (!a.length || !b.length) return 0;
  let prev = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const row = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) {
      row[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], row[j - 1]);
    }
    prev = row;
  }
  return (2 * prev[b.length]) / (a.length + b.length);
}

function attrsRatio(a: Record<string, string>, b: Record<string, string>): number {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (!ka.length && !kb.length) return 1;
  const values = (o: Record<string, string>, keys: string[]) => keys.map(k => o[k].slice(0, TEXT_CAP)).join('\n');
  return 0.5 * ratio(ka, kb) + 0.5 * ratio(values(a, ka), values(b, kb));
}

/** 0..1: the mean of every comparison both elements can answer, so a missing id does not count against a match. */
export function similarity(a: Fingerprint, b: Fingerprint): number {
  const list = (names: string[]) => names.slice(0, LIST_CAP); // saved fingerprints may hold longer lists
  const scores = [
    a.tag === b.tag ? 1 : 0,
    attrsRatio(a.attrs, b.attrs),
    ratio(list(a.path), list(b.path)),
    ratio(list(a.siblings), list(b.siblings)),
    ratio(list(a.children), list(b.children)),
  ];
  if (a.text) scores.push(ratio(a.text, b.text));
  // The attributes people actually select by weigh in on their own, on top of the whole-attribute score.
  for (const key of ['class', 'id', 'href', 'src']) {
    if (a.attrs[key] && b.attrs[key]) {
      const split = (v: string) => (key === 'class' ? v.split(/\s+/).sort() : v.slice(0, TEXT_CAP));
      scores.push(ratio(split(a.attrs[key]), split(b.attrs[key])));
    }
  }
  if (a.parent && b.parent) {
    scores.push(a.parent.tag === b.parent.tag ? 1 : 0, attrsRatio(a.parent.attrs, b.parent.attrs));
    if (a.parent.text) scores.push(ratio(a.parent.text, b.parent.text));
  }
  return scores.reduce((sum, s) => sum + s, 0) / scores.length;
}

/** The element of this page most like a stored fingerprint, or null when nothing is close enough. */
export function relocate($: CheerioAPI, stored: Fingerprint): { el: Element; score: number } | null {
  let best: { el: Element; score: number } | null = null;
  // Same tag only: a redesign renames classes and moves blocks, it rarely turns a <span> price into a <div>.
  for (const el of $(stored.tag).toArray().filter(isTag).slice(0, 3000)) {
    const score = similarity(stored, fingerprint(el));
    if (!best || score > best.score) best = { el, score };
  }
  return best && best.score >= RELOCATE_MIN_SCORE ? best : null;
}

/**
 * Every element built like the example (Scrapling's find_similar): same tag at the same depth under
 * the same kind of parent and grandparent, with alike attribute names and classes. Point a selector at
 * one product card and get them all.
 */
export function findSimilar($: CheerioAPI, example: Element, minAttrRatio = 0.2): Element[] {
  const path = pathOf(example);
  const shape = (el: Element) => [...Object.keys(el.attribs).sort(), ...(el.attribs.class ?? '').split(/\s+/).sort()];
  const want = shape(example);
  return $(example.name)
    .toArray()
    .filter(isTag)
    .filter(el => {
      const p = pathOf(el);
      return (
        p.length === path.length &&
        p[p.length - 2] === path[path.length - 2] &&
        p[p.length - 3] === path[path.length - 3] &&
        ratio(want, shape(el)) >= minAttrRatio
      );
    });
}
