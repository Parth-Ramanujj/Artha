/**
 * Security audit gate (`npm run check:audit`, CI job "Security audit").
 *
 * `npm audit --audit-level=high`, except for the advisories in REVIEWED: ones with no version this
 * tree can move to yet. npm audit cannot accept a single advisory, so one of those keeps the job red
 * for good, and a red job hides every new advisory. A new HIGH or CRITICAL advisory still fails, and
 * so does an entry npm no longer reports, so the list cannot outlive its reason.
 */
'use strict';

const { spawnSync } = require('child_process');

// Advisory id -> why nothing can be installed to fix it today. Delete an entry when its fix is in.
const REVIEWED = {
  // No fixed release exists. It only unpacks the Chrome that Puppeteer downloads from Google (Docker
  // build, npm install); no file from a user reaches it. @puppeteer/browsers 3 dropped it, but
  // whatsapp-web.js pins puppeteer 24.38.0, which needs @puppeteer/browsers 2.
  'GHSA-jmr9-qjv8-65gv': 'extract-zip has no fixed version',
  'GHSA-7pqw-9j4j-h8q3': 'extract-zip has no fixed version',
  // Fixed in domutils 4.1.0 and parse5 8.1.1. cheerio 1.2.0, the newest, breaks on domutils 4
  // ("adapter.isTag is not a function"). It runs on parse5 8, but that is ESM only and Jest 30.5
  // refuses to load it ("Must use import to load ES Module"), so every spec that imports cheerio
  // fails. Delete with the cheerio release that depends on them.
  'GHSA-42h4-gpjh-8xhf': 'domutils 4 breaks cheerio 1.2.0',
  'GHSA-67qx-9g9r-35qr': 'domutils 4 breaks cheerio 1.2.0',
  'GHSA-wp8c-jm64-5g84': 'parse5 8 is ESM only, Jest cannot load it',
};

/** Sorts the HIGH and CRITICAL advisories of an `npm audit --json` report against the reviewed list. */
function judge(report, reviewed = REVIEWED) {
  const found = new Map();
  for (const pkg of Object.values(report.vulnerabilities)) {
    for (const via of pkg.via) {
      // A string names the next package in the chain; the advisory itself is an object.
      if (typeof via === 'object' && (via.severity === 'high' || via.severity === 'critical')) {
        found.set(via.url.split('/').pop(), `${via.name}: ${via.title} (${via.url})`);
      }
    }
  }
  return {
    open: [...found].filter(([id]) => !(id in reviewed)).map(([, text]) => text),
    accepted: [...found].filter(([id]) => id in reviewed).map(([id, text]) => `${text} [${reviewed[id]}]`),
    stale: Object.keys(reviewed).filter(id => !found.has(id)),
  };
}

function main() {
  const res = spawnSync('npm audit --json', { shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let report;
  try {
    report = JSON.parse(res.stdout);
  } catch {
    report = null;
  }
  // No report (registry down, no lockfile) must not pass as "nothing found".
  if (!report || !report.vulnerabilities) {
    console.error(`npm audit gave no report:\n${res.stderr || res.stdout || res.error}`);
    return 1;
  }
  const { open, accepted, stale } = judge(report);
  for (const line of accepted) console.log(`reviewed, no fix to install yet: ${line}`);
  for (const line of open) console.error(`HIGH or CRITICAL advisory: ${line}`);
  for (const id of stale)
    console.error(`${id} is no longer reported: delete it from REVIEWED in scripts/check-audit.js`);
  return open.length || stale.length ? 1 : 0;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = { judge, REVIEWED };
