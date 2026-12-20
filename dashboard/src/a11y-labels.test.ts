import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

// Every form control needs an accessible name (WCAG 2.2 AA, 4.1.2): an aria-label, aria-labelledby, an id a
// <label htmlFor> can point at, or a wrapping <label>. A placeholder is not a name. This fails on a new control
// that has none of them (FE-03).

const SRC = dirname(fileURLToPath(import.meta.url));

// Files another session was editing when the rest were labelled; remove each once it is done.
const PENDING: Record<string, string> = {
  'pages/SlaTracking.tsx': 'being rewritten in another session (SLA tickets)',
};

// Files whose own Field wrapper names every control, which a text scan cannot see.
const NAMED_BY_WRAPPER: Record<string, string> = {
  'components/ai-calling/AgentTab.tsx': 'Field clones an id onto the control and renders <label htmlFor={id}>',
  'components/ai-agents/AgentFormModal.tsx': 'Field wraps each control in a <label>',
};

function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) tsxFiles(path, out);
    else if (path.endsWith('.tsx') && !path.includes('.test.')) out.push(path);
  }
  return out;
}

/** The attribute text of a JSX tag starting at `from` (just after the tag name): ends at the first `>` outside braces and quotes. */
function tagAttrs(src: string, from: number): string {
  let depth = 0;
  let quote = '';
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === quote && src[i - 1] !== '\\') quote = '';
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return src.slice(from, i);
  }
  return src.slice(from);
}

function unlabeled(src: string): number[] {
  const lines: number[] = [];
  const re = /<(input|select|textarea)\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const attrs = tagAttrs(src, m.index + m[0].length);
    if (/type=["'](hidden|submit|button)["']/.test(attrs)) continue;
    if (/aria-label|aria-labelledby|\bid=/.test(attrs)) continue;
    const before = src.slice(Math.max(0, m.index - 400), m.index);
    if (before.lastIndexOf('<label') > before.lastIndexOf('</label>')) continue; // wrapped in <label>
    lines.push(src.slice(0, m.index).split('\n').length);
  }
  return lines;
}

test('every input, select and textarea has an accessible name', () => {
  const missing: string[] = [];
  for (const file of tsxFiles(SRC)) {
    const rel = relative(SRC, file).replace(/\\/g, '/');
    if (rel in PENDING || rel in NAMED_BY_WRAPPER) continue;
    for (const line of unlabeled(readFileSync(file, 'utf8'))) missing.push(`${rel}:${line}`);
  }
  assert.deepEqual(missing, [], `Give these controls an aria-label (or a <label htmlFor> + id):\n${missing.join('\n')}`);
});

test('the scan sees a bare input and accepts the ways of naming one', () => {
  assert.deepEqual(unlabeled('<div><input value={x} placeholder="Name" /></div>'), [1]);
  assert.deepEqual(unlabeled('<input aria-label="Name" />'), []);
  assert.deepEqual(unlabeled('<input id="name" />'), []);
  assert.deepEqual(unlabeled('<label>Name <input /></label>'), []);
  assert.deepEqual(unlabeled('<input type="hidden" />'), []);
  // An arrow function's `>` does not end the tag, so a name written after it still counts.
  assert.deepEqual(unlabeled('<input onChange={e => set(e.target.value)} aria-label="Name" />'), []);
  assert.deepEqual(unlabeled('<input onChange={e => set(e.target.value)} placeholder="x" />'), [1]);
});
