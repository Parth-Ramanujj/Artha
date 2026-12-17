import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const CATALOGS = join(SRC, 'i18n', 'marketing');

/** Every literal text passed to mt(). The keys are the English texts. */
const used = new Set<string>();
for (const file of readdirSync(SRC, { recursive: true, encoding: 'utf8' })) {
  if (!/\.tsx?$/.test(file) || /\.test\.ts$/.test(file) || file.endsWith('marketing.ts')) continue;
  const code = readFileSync(join(SRC, file), 'utf8');
  for (const m of code.matchAll(/\bmt\(\s*('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\$]|\\.)*`)/g)) {
    used.add((0, eval)(m[1]) as string); // our own source: turns the literal into its text
  }
}

const tokens = (s: string) => (s.match(/\{\{[^}]+\}\}/g) ?? []).map(x => x.replace(/\s/g, '')).sort();

for (const lang of readdirSync(CATALOGS)) {
  const catalog: Record<string, string> = {};
  for (const file of readdirSync(join(CATALOGS, lang)))
    Object.assign(catalog, JSON.parse(readFileSync(join(CATALOGS, lang, file), 'utf8')));

  test(`${lang}: every Marketing text is translated and keeps its {{values}}`, () => {
    assert.deepEqual(
      [...used].filter(key => !catalog[key]?.trim()),
      [],
    );
    for (const [key, text] of Object.entries(catalog)) assert.deepEqual(tokens(text), tokens(key), key);
  });
}
