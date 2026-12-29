import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage, Server } from 'http';
import type { Duplex } from 'stream';
import WebSocket, { WebSocketServer } from 'ws';
import { createLogger } from '../../common/services/logger.service';
import { resolveClientIp } from '../../common/utils/ip';
import { wsText } from '../ai-calling/sarvam';
import { SlidingWindowLimiter, TokenBucketLimiter } from '../events/ws-rate-limit';
import {
  DEVICE_SOCKET_PATH,
  parseDeviceMessage,
  PROTOCOL_VERSION,
  type DeviceHello,
  type DeviceMessage,
  type ServerMessage,
} from './device-protocol';

const MAX_PAYLOAD = 64 * 1024;
const PING_MS = 25_000;

/** What the rest of the module does with a phone; the gateway itself only knows sockets. */
export interface DeviceHandler {
  authenticate(token: string): Promise<{ id: string } | null>;
  /** 'unpaired': the phone was removed. A thrown error leaves the event with the phone, which sends it again. */
  onMessage(phoneId: string, msg: DeviceMessage): Promise<'ok' | 'unpaired'>;
}

interface Connection {
  ws: WebSocket;
  hello: DeviceHello | null;
}

/**
 * The websocket each paired phone keeps open to this server.
 * shortcut: connections live in this process, as the whole product does; share them before running a second instance.
 */
@Injectable()
export class DeviceGatewayService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = createLogger('SimPhoneGateway');
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD, perMessageDeflate: false });
  private readonly connections = new Map<string, Connection>();
  private readonly alive = new WeakSet<WebSocket>();
  private readonly handshakes = new SlidingWindowLimiter(30, 60_000);
  private readonly frames = new TokenBucketLimiter(20, 100);
  private server?: Server;
  private pinger?: NodeJS.Timeout;
  private readonly onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) =>
    this.handleUpgrade(req, socket, head);

  handler?: DeviceHandler;

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    this.server = this.adapterHost.httpAdapter?.getHttpServer() as Server | undefined;
    this.server?.on('upgrade', this.onUpgrade);
    this.pinger = setInterval(() => this.ping(), PING_MS);
    this.pinger.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.pinger);
    this.server?.off('upgrade', this.onUpgrade);
    this.connections.clear();
    for (const client of this.wss.clients) client.terminate();
    this.wss.close();
  }

  /** What the phone said about itself, or null while it is not connected and ready. */
  hello(phoneId: string): DeviceHello | null {
    const connection = this.connections.get(phoneId);
    return connection?.ws.readyState === WebSocket.OPEN ? connection.hello : null;
  }

  isOnline(phoneId: string): boolean {
    return this.hello(phoneId) !== null;
  }

  /** False when the phone is not connected; nothing is kept for later, so no call starts long after it was asked. */
  send(phoneId: string, msg: ServerMessage): boolean {
    if (!this.isOnline(phoneId)) return false;
    this.write(this.connections.get(phoneId)!.ws, msg);
    return true;
  }

  disconnect(phoneId: string): void {
    const connection = this.connections.get(phoneId);
    this.connections.delete(phoneId);
    if (connection) this.refuse(connection.ws);
  }

  private write(ws: WebSocket, msg: ServerMessage): void {
    ws.send(JSON.stringify(msg));
  }

  /** The message, not the close code, tells the phone: some hosts (Render) lose the server's close frame. */
  private refuse(ws: WebSocket): void {
    if (ws.readyState === WebSocket.OPEN) this.write(ws, { type: 'unpaired' });
    ws.close(4401, 'unpaired');
  }

  private ping(): void {
    for (const client of this.wss.clients) {
      if (!this.alive.has(client)) {
        client.terminate();
        continue;
      }
      this.alive.delete(client);
      client.ping();
    }
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const path = (req.url ?? '').split('?')[0].replace(/\/+$/, '');
    if (path !== DEVICE_SOCKET_PATH) return; // Socket.IO and the call audio streams handle theirs
    const ip = resolveClientIp(req, this.config.get<string[]>('security.trustedProxies') ?? []);
    if (!this.handshakes.allow(ip)) {
      socket.destroy();
      return;
    }
    // Before any await: Socket.IO ends every other websocket that has written nothing within a second, so a slow
    // database lookup here would cut the phone off. Who it is gets checked right after.
    this.wss.handleUpgrade(req, socket, head, ws => {
      this.alive.add(ws);
      ws.on('pong', () => this.alive.add(ws));
      ws.on('error', err => this.logger.warn(`Phone websocket error: ${err.message}`));
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
      void this.accept(ws, token, ip).catch(err => {
        this.logger.error('Could not check a phone', err instanceof Error ? err.message : String(err));
        ws.close(1011, 'try again');
      });
    });
  }

  private async accept(ws: WebSocket, token: string | undefined, ip: string): Promise<void> {
    const phone = token ? await this.handler?.authenticate(token) : null;
    if (!phone) return this.refuse(ws);
    // Behind a proxy all phones can share one address: only failed logins count against it.
    this.handshakes.refund(ip);
    if (ws.readyState !== WebSocket.OPEN) return;
    const connection: Connection = { ws, hello: null };
    this.connections.get(phone.id)?.ws.terminate();
    this.connections.set(phone.id, connection);
    ws.once('close', () => {
      if (this.connections.get(phone.id) !== connection) return; // replaced by a newer one
      this.connections.delete(phone.id);
      this.logger.log(`Phone ${phone.id} disconnected`);
    });
    // One after another, so events keep the order the phone sent them in.
    let queue = Promise.resolve();
    ws.on('message', raw => {
      if (!this.frames.allow(phone.id)) return ws.terminate();
      queue = queue.then(() => this.receive(phone.id, connection, wsText(raw)));
    });
    this.write(ws, { type: 'ready', v: PROTOCOL_VERSION });
    this.logger.log(`Phone ${phone.id} connected`);
  }

  private async receive(phoneId: string, connection: Connection, text: string): Promise<void> {
    const reply = (msg: ServerMessage) => {
      if (connection.ws.readyState === WebSocket.OPEN) this.write(connection.ws, msg);
    };
    const message = parseDeviceMessage(text);
    if (!message.ok) return reply({ type: 'invalid', eventId: message.eventId });
    try {
      // Before the handler: what it sends back to a hello (access, agents) needs the phone to count as online.
      if (message.ok.type === 'hello') connection.hello = message.ok;
      if ((await this.handler?.onMessage(phoneId, message.ok)) === 'unpaired') return this.refuse(connection.ws);
      if ('eventId' in message.ok) reply({ type: 'ack', eventId: message.ok.eventId });
    } catch (err) {
      this.logger.error(
        `Could not store a ${message.ok.type} message of phone ${phoneId}`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}
