import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage, Server } from 'http';
import type { Duplex } from 'stream';
import WebSocket, { WebSocketServer } from 'ws';
import { CallRunnerService } from './call-runner.service';
import { wsText } from './sarvam';
import type { CallTransport } from './call-session';
import { BrowserTransport, ExotelTransport, PlivoTransport, TwilioTransport } from './transports';
import { AiCallingService } from './ai-calling.service';
import { STREAM_PATHS } from './telephony';
import type { LineName } from './telephony-types';
import { aiCallingLog } from './ai-calling-log.service';
import { createLogger } from '../../common/services/logger.service';

export const TWILIO_STREAM_PATH = STREAM_PATHS.twilio;
export const BROWSER_STREAM_PATH = '/api/ai-calling/browser';
/** Phone line by audio websocket path. */
const PHONE_PATHS = new Map(Object.entries(STREAM_PATHS).map(([name, path]) => [path, name as LineName]));
// The first message (Twilio "start" / browser "start") must carry the call token within this time.
const START_TIMEOUT_MS = 10_000;
const MAX_PAYLOAD = 256 * 1024;

/** The event name of a stream's first message, for the log; never its content. */
function eventName(raw: WebSocket.RawData): string {
  try {
    const msg = JSON.parse(wsText(raw)) as { event?: unknown; type?: unknown } | null;
    const name = msg?.event ?? msg?.type;
    return typeof name === 'string' ? name.slice(0, 40) : 'unnamed';
  } catch {
    return 'not JSON';
  }
}

/** Accepts the audio websockets for AI calls on the API's own HTTP server. */
@Injectable()
export class MediaGatewayService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = createLogger('AiCallMediaGateway');
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD, perMessageDeflate: false });
  private server?: Server;
  private readonly onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) =>
    this.handleUpgrade(req, socket, head);

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly runner: CallRunnerService,
    private readonly calling: AiCallingService,
  ) {}

  onApplicationBootstrap(): void {
    const server = this.adapterHost.httpAdapter?.getHttpServer() as Server | undefined;
    if (!server) return;
    this.server = server;
    server.on('upgrade', this.onUpgrade);
  }

  async onModuleDestroy(): Promise<void> {
    // Before the sockets close: closing them first would end every call as if the customer hung up.
    await this.runner.drain();
    this.server?.off('upgrade', this.onUpgrade);
    for (const client of this.wss.clients) client.terminate();
    this.wss.close();
  }

  /**
   * A phone company's stream for its path. Twilio and Plivo calls are hung up through their API (on Twilio,
   * so the TwiML after <Connect>, the failure message, does not play); Exotel ends when the socket closes.
   * The app on a paired phone speaks the browser's messages, and ends its call on 'hangup' or when the socket closes.
   */
  private phoneTransport(name: LineName, ws: WebSocket): CallTransport {
    if (name === 'sim') return new BrowserTransport(ws);
    const endCall = (sid: string) => this.calling.hangup(name, sid);
    if (name === 'plivo') return new PlivoTransport(ws, endCall);
    if (name === 'exotel') return new ExotelTransport(ws);
    return new TwilioTransport(ws, endCall);
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const path = (req.url ?? '').split('?')[0].replace(/\/+$/, '');
    if (!path.startsWith('/socket.io')) {
      this.logger.log(
        `Websocket upgrade request for ${path || '/'} from ${req.headers['user-agent'] ?? 'unknown client'}`,
      );
    }
    const phone = PHONE_PATHS.get(path);
    if (!phone && path !== BROWSER_STREAM_PATH) return; // socket.io and others handle theirs
    // Plivo and Exotel carry the call token in the stream URL; Twilio sends it in its start message.
    const urlToken = new URL(req.url ?? '/', 'http://local').searchParams.get('token') ?? undefined;
    this.wss.handleUpgrade(req, socket, head, ws => {
      if (req.headers['x-openwa-probe'] === 'diagnostics') {
        ws.close(1000, 'diagnostic-probe');
        return;
      }
      const browser = !phone;
      const transport = phone ? this.phoneTransport(phone, ws) : new BrowserTransport(ws);
      const label = phone ? phone[0].toUpperCase() + phone.slice(1) : 'Browser';
      this.logger.log(`${label} audio websocket opened`);
      const channel = browser ? 'browser' : 'phone';
      const openedAt = Date.now();
      const urlCallId = this.runner.tokens.verify(urlToken);
      aiCallingLog.info('media', `${label} audio websocket opened`, {
        callId: urlCallId,
        channel,
        details: { userAgent: req.headers['user-agent'] ?? null },
      });
      let started = false;
      let closing: { code: number; reason: string } | undefined;
      transport.once('closing', (ours: { code: number; reason: string }) => (closing = ours));
      ws.once('message', raw => {
        aiCallingLog.info('media', `${label} stream first message: ${eventName(raw)}`, {
          callId: urlCallId,
          channel,
          details: { msSinceOpen: Date.now() - openedAt },
        });
      });
      ws.on('error', err => {
        this.logger.warn(`${label} audio websocket error: ${err instanceof Error ? err.message : String(err)}`);
      });
      ws.once('close', (code, reason) => {
        clearTimeout(timeout);
        const by = closing ? `us: ${closing.reason}` : `${browser ? 'the browser' : label}`;
        const message = `${label} audio websocket closed${started ? '' : ' before it started'} (code ${code}) by ${by}`;
        this.logger[started ? 'log' : 'warn'](message);
        aiCallingLog.record(started ? 'info' : 'warn', 'media', message, {
          callId: urlCallId,
          channel,
          details: {
            code,
            reason: closing?.reason ?? (reason.toString() || null),
            closedByUs: Boolean(closing),
            msSinceOpen: Date.now() - openedAt,
          },
        });
      });
      const timeout = setTimeout(
        () => transport.hangup(1008, `no start message within ${START_TIMEOUT_MS / 1000} s`),
        START_TIMEOUT_MS,
      );
      transport.once('start', ({ token, callId }: { token?: string; callId?: string }) => {
        started = true;
        clearTimeout(timeout);
        aiCallingLog.info('media', `${label} stream start received`, {
          callId: urlCallId,
          channel,
          details: { msSinceOpen: Date.now() - openedAt },
        });
        void this.runner
          .attach(token ?? urlToken, transport, browser ? 'browser' : 'phone', callId)
          .then(ok => {
            if (!ok) {
              this.logger.warn(`Rejected ${label} stream with an invalid or stale token`);
              aiCallingLog.warn('media', `Rejected ${label} stream with an invalid or stale token`, {
                callId: callId ?? null,
                channel: browser ? 'browser' : 'phone',
              });
            }
          })
          .catch(err => {
            this.logger.error('Could not start AI call', err instanceof Error ? err.message : String(err));
            aiCallingLog.error(
              'media',
              `Could not start AI call: ${err instanceof Error ? err.message : String(err)}`,
              {
                callId: callId ?? null,
                channel: browser ? 'browser' : 'phone',
                details: { error: err instanceof Error ? err.message : String(err) },
              },
            );
            transport.hangup(1011, 'could not start the call');
          });
      });
    });
  }
}
