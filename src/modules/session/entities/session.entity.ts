import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, UpdateDateColumn } from 'typeorm';
import { DateTransformer } from '../../../common/transformers/date.transformer';
import { jsonColumnType, dateColumnType } from '../../../common/utils/column-types';
import { secretTransformer } from '../../social-automation/entities/secret.transformer';

/** The Cloud API credentials a session may carry in config.cloudApi; stored encrypted like other tokens (SEC-06). */
export const CLOUD_API_SECRET_FIELDS = ['accessToken', 'appSecret', 'verifyToken'] as const;

const mapCloudSecrets = (config: unknown, fn: (v: string) => unknown): unknown => {
  if (!config || typeof config !== 'object') return config;
  const cloud = (config as Record<string, unknown>).cloudApi;
  if (!cloud || typeof cloud !== 'object') return config;
  const next = { ...(cloud as Record<string, unknown>) };
  for (const key of CLOUD_API_SECRET_FIELDS) if (typeof next[key] === 'string') next[key] = fn(next[key]);
  return { ...(config as Record<string, unknown>), cloudApi: next };
};

const sessionConfigTransformer = {
  to: (value: unknown) => mapCloudSecrets(value, v => secretTransformer.to(v)),
  from: (value: unknown) => mapCloudSecrets(value, v => secretTransformer.from(v)),
};

export enum SessionStatus {
  CREATED = 'created',
  INITIALIZING = 'initializing',
  QR_READY = 'qr_ready',
  AUTHENTICATING = 'authenticating',
  READY = 'ready',
  DISCONNECTED = 'disconnected',
  ACTION_REQUIRED = 'action_required',
  FAILED = 'failed',
}

export enum EngineType {
  WHATSAPP_WEB_JS = 'whatsapp-web.js',
  BAILEYS = 'baileys',
  CLOUD_API = 'cloud-api',
}

@Entity('sessions')
export class Session {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 100, unique: true })
  name: string;

  @Column({
    type: 'varchar',
    length: 50,
    default: SessionStatus.CREATED,
  })
  status: SessionStatus;

  @Column({ type: 'varchar', length: 20, nullable: true })
  phone: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  pushName: string | null;

  @Column({ type: 'varchar', length: 36, nullable: true })
  businessId: string | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  engineType: EngineType | null;

  @Column({ type: jsonColumnType(), default: '{}', transformer: sessionConfigTransformer })
  config: Record<string, unknown>;

  // Phase 3: Proxy per session
  @Column({ type: 'varchar', length: 255, nullable: true })
  proxyUrl: string | null;

  @Column({ type: 'varchar', length: 10, nullable: true })
  proxyType: 'http' | 'https' | 'socks4' | 'socks5' | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  connectedAt: Date | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  lastActiveAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  /**
   * Transient (non-persisted) human-readable reason for the most recent terminal
   * engine failure. Populated at read time from the in-memory error map so the
   * dashboard can explain a FAILED status; intentionally not a column because it
   * is runtime state that resets when the engine re-initializes.
   */
  lastError?: string;
}
