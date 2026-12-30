import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const CATALOGS = join(HERE, '..', '..', 'i18n', 'marketing');

/**
 * Every exported map or list of texts whose name ends in _LABEL, from the labels.ts of each tab's folder.
 * marketing.test.ts sees only texts written inside mt(); these reach it through a variable.
 */
const texts: string[] = [];
for (const file of readdirSync(HERE, { recursive: true, encoding: 'utf8' }))
  if (/[/\\]labels\.ts$/.test(file)) {
    const all = (await import(pathToFileURL(join(HERE, file)).href)) as Record<string, unknown>;
    for (const [name, map] of Object.entries(all))
      if (name.endsWith('_LABEL')) texts.push(...Object.values(map as Record<string, string>));
  }

for (const lang of ['gu', 'hi'])
  test(`${lang}: every label of the tabs is translated`, () => {
    const dir = join(CATALOGS, lang);
    const catalog: Record<string, string> = Object.assign(
      {},
      ...readdirSync(dir).map(f => JSON.parse(readFileSync(join(dir, f), 'utf8'))),
    );
    assert.deepEqual(
      texts.filter(text => !catalog[text]?.trim()),
      [],
    );
  });
