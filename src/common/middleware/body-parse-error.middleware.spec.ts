import express, { json } from 'express';
import type { AddressInfo } from 'node:net';
import { bodyParseErrorHandler } from './body-parse-error.middleware';

// API-01: a too-large or broken body on /api answered "404 Cannot POST" instead of 413 or 400.
describe('bodyParseErrorHandler', () => {
  const post = async (body: string) => {
    const app = express();
    app.use(json({ limit: '1kb' }));
    app.use(bodyParseErrorHandler);
    app.post('/api/x', (_req, res) => res.json({ ok: true }));
    // what @nestjs/serve-static does with any later error on an excluded /api path
    app.use((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(404).json({ message: 'Cannot POST /api/x' });
    });
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const r = await fetch(`http://127.0.0.1:${port}/api/x`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      return { status: r.status, body: (await r.json()) as { message?: string } };
    } finally {
      server.close();
    }
  };

  it('answers 413 for a body over the limit', async () => {
    const r = await post(JSON.stringify({ data: 'x'.repeat(5000) }));
    expect(r.status).toBe(413);
    expect(r.body.message).toMatch(/BODY_SIZE_LIMIT/);
  });

  it('answers 400 for broken JSON', async () => {
    expect((await post('{"a":')).status).toBe(400);
  });

  it('leaves a good body alone', async () => {
    expect((await post('{"a":1}')).status).toBe(200);
  });
});
