import * as http from 'http';
import * as net from 'net';
import { pipeline } from 'stream';
import { pinnedLookup, resolveSafeFetchTarget } from '../../common/security/ssrf-guard';

const CONNECT_TIMEOUT_MS = 30_000;

/**
 * The only way out for the scraper's Chrome: a forward proxy on this machine that checks every address and
 * connects to exactly the address it checked. It covers what watching one tab cannot: pop-ups, WebSockets,
 * workers, and a name that resolves to an internal address the second time (DNS rebinding).
 */
export class EgressProxy {
  private server: Promise<http.Server> | null = null;

  /** The proxy's address, starting it on first use. */
  async url(): Promise<string> {
    const server = await (this.server ??= this.start());
    return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  }

  async close(): Promise<void> {
    const server = await this.server?.catch(() => null);
    this.server = null;
    server?.closeAllConnections();
    server?.close();
  }

  private start(): Promise<http.Server> {
    const server = http.createServer((req, res) => void this.plain(req, res));
    server.on('connect', (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
      void this.tunnel(req, client, head);
    });
    return new Promise((resolve, reject) => {
      server.once('error', err => {
        this.server = null;
        reject(err);
      });
      server.listen(0, '127.0.0.1', () => {
        server.unref();
        resolve(server);
      });
    });
  }

  /** Where to connect for a URL; throws for an internal address. */
  private async target(raw: string) {
    const addresses = await resolveSafeFetchTarget(raw);
    const url = new URL(raw);
    return {
      url,
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80),
      ...(addresses ? { lookup: pinnedLookup(addresses) } : {}),
    };
  }

  /** https:// and WebSockets: Chrome asks for a raw connection to host:port. */
  private async tunnel(req: http.IncomingMessage, client: net.Socket, head: Buffer): Promise<void> {
    client.on('error', () => client.destroy());
    try {
      const { host, port, lookup } = await this.target(`https://${req.url}/`);
      const site = net.connect({ host, port, lookup });
      site.setTimeout(CONNECT_TIMEOUT_MS, () => site.destroy());
      site.once('connect', () => {
        site.setTimeout(0);
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) site.write(head);
        site.pipe(client);
        client.pipe(site);
      });
      site.on('error', () => client.destroy());
      site.on('close', () => client.destroy());
      client.on('close', () => site.destroy());
      if (client.destroyed) site.destroy();
    } catch {
      client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
    }
  }

  /** http://: Chrome sends the whole address in the request line. */
  private async plain(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const refuse = (status: number) => {
      if (res.headersSent) res.destroy();
      else res.writeHead(status, { 'Content-Length': 0 }).end();
    };
    try {
      const { url, host, port, lookup } = await this.target(req.url ?? '');
      const { 'proxy-connection': _c, 'proxy-authorization': _a, ...headers } = req.headers;
      const site = http.request({
        host,
        port,
        lookup,
        method: req.method,
        path: url.pathname + url.search,
        headers,
        agent: false, // never a pooled socket: each request goes to the address checked for it
        timeout: CONNECT_TIMEOUT_MS,
      });
      site.on('timeout', () => site.destroy());
      site.on('error', () => refuse(502));
      site.on('response', answer => {
        try {
          res.writeHead(answer.statusCode ?? 502, answer.rawHeaders);
          pipeline(answer, res, () => undefined);
        } catch {
          site.destroy(); // a header this Node refuses to pass on
          refuse(502);
        }
      });
      pipeline(req, site, () => undefined);
    } catch {
      refuse(403);
    }
  }
}
