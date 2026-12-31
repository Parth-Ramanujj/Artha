import { readdirSync, readFileSync, statSync } from 'fs';
import * as path from 'path';

/**
 * The dashboard logs the user out when the API rejects their key with 401. A 401 thrown for anything else
 * (an expired Google or Meta token, a bad webhook from a third party) once logged people out of YouTube
 * Studio. Only these places may throw UnauthorizedException; everything else uses 400/403.
 */
const ALLOWED = [
  'modules/auth/',
  'common/security/bull-board-auth.middleware.ts',
  'core/agent-tools/tool-invoker.ts', // validates the caller's API key, like the REST guard
  'modules/metrics/metrics.service.ts', // Prometheus scrape token, never called by the dashboard
  'modules/commerce/shopify.controller.ts', // Shopify webhook signature, answered to Shopify
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.ts$/.test(name) && !/\.spec\.ts$/.test(name) ? [full] : [];
  });
}

describe('401 responses', () => {
  it('are thrown only by API-key authentication code', () => {
    const root = path.join(__dirname, '..');
    const offenders = sourceFiles(root)
      .map(f => path.relative(root, f).split(path.sep).join('/'))
      .filter(rel => !ALLOWED.some(a => rel.startsWith(a)))
      .filter(rel =>
        /new UnauthorizedException\(|HttpStatus\.UNAUTHORIZED/.test(readFileSync(path.join(root, rel), 'utf8')),
      );
    expect(offenders).toEqual([]);
  });
});
