import * as http from 'http';
import * as net from 'net';
import { EgressProxy } from './scraper-egress';

// Stands in for DNS: "good.test" was checked and found at 127.0.0.1, anything else is refused as internal.
jest.mock('../../common/security/ssrf-guard', () => ({
  ...jest.requireActual<object>('../../common/security/ssrf-guard'),
  resolveSafeFetchTarget: (raw: string) =>
    new URL(raw).hostname === 'good.test'
      ? Promise.resolve([{ address: '127.0.0.1', family: 4 }])
      : Promise.reject(new Error('internal address')),
}));

describe('the way out of the scraper browser', () => {
  let site: http.Server;
  let sitePort: number;
  const seen: string[] = [];
  const proxy = new EgressProxy();

  beforeAll(async () => {
    site = http.createServer((req, res) => {
      seen.push(`${req.method} ${req.headers.host} ${req.url}`);
      if (req.url === '/drop') req.socket.destroy();
      else req.pipe(res.writeHead(200, { 'X-Site': 'yes' }));
    });
    await new Promise<void>(r => site.listen(0, '127.0.0.1', r));
    sitePort = (site.address() as net.AddressInfo).port;
  });
  afterAll(async () => {
    await proxy.close();
    site.closeAllConnections();
    site.close();
  });
  beforeEach(() => seen.splice(0));

  const get = async (url: string, body = '') => {
    const at = new URL(await proxy.url());
    return new Promise<{ status?: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          host: at.hostname,
          port: at.port,
          method: 'POST',
          path: url,
          headers: { Host: new URL(url).host },
          agent: false,
        },
        res => {
          let text = '';
          res.on('data', (d: Buffer) => (text += d.toString()));
          res.on('end', () => resolve({ status: res.statusCode, body: text }));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  };
  const connect = async (target: string, send: string) => {
    const socket = net.connect(Number(new URL(await proxy.url()).port), '127.0.0.1');
    let text = '';
    socket.on('data', d => {
      text += d.toString();
      if (text.endsWith('Established\r\n\r\n')) socket.write(send);
    });
    socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    await new Promise(r => socket.once('close', r));
    return text;
  };

  it('passes a request on to the address that was checked, without looking the name up again', async () => {
    // good.test exists in no DNS: only the checked address can have been used.
    await expect(get(`http://good.test:${sitePort}/a?b=1`, 'hello')).resolves.toEqual({ status: 200, body: 'hello' });
    expect(seen).toEqual([`POST good.test:${sitePort} /a?b=1`]);
  });

  it('refuses an internal address, plain or tunnelled', async () => {
    await expect(get(`http://127.0.0.1:${sitePort}/secret`)).resolves.toMatchObject({ status: 403 });
    await expect(connect(`127.0.0.1:${sitePort}`, '')).resolves.toContain('403 Forbidden');
    expect(seen).toEqual([]);
  });

  it('opens a tunnel for https and WebSockets', async () => {
    const answer = await connect(
      `good.test:${sitePort}`,
      'GET /ws HTTP/1.1\r\nHost: good.test\r\nConnection: close\r\n\r\n',
    );
    expect(answer).toContain('X-Site: yes');
    expect(seen).toEqual(['GET good.test /ws']);
  });

  it('survives a site that hangs up', async () => {
    await expect(get(`http://good.test:${sitePort}/drop`)).resolves.toMatchObject({ status: 502 });
  });
});
