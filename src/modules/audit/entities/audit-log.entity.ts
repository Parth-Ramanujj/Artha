import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, Index } from 'typeorm';

export enum AuditAction {
  // API Key events
  API_KEY_CREATED = 'api_key_created',
  API_KEY_UPDATED = 'api_key_updated',
  API_KEY_USED = 'api_key_used',
  API_KEY_REVOKED = 'api_key_revoked',
  API_KEY_DELETED = 'api_key_deleted',
  API_KEY_AUTH_FAILED = 'api_key_auth_failed',

  // Login accounts (login ID + password, created by the super admin).
  ACCOUNT_LOGIN = 'account_login',
  ACCOUNT_LOGIN_FAILED = 'account_login_failed',
  ACCOUNT_CREATED = 'account_created',
  ACCOUNT_UPDATED = 'account_updated',
  ACCOUNT_DELETED = 'account_deleted',
  ACCOUNT_PASSWORD_CHANGED = 'account_password_changed',

  // Rate-limit enforcement (sampled: at most one row per subject+kind per minute — see
  // EventsGateway — so enforcing a limit never becomes an audit-write flood of its own).
  RATE_LIMIT_EXCEEDED = 'rate_limit_exceeded',

  // Queue dashboard (Bull Board) events
  QUEUE_BOARD_MUTATED = 'queue_board_mutated',

  // Session events
  SESSION_CREATED = 'session_created',
  SESSION_STARTED = 'session_started',
  SESSION_STOPPED = 'session_stopped',
  SESSION_FORCE_KILLED = 'session_force_killed',
  SESSION_LOGGED_OUT = 'session_logged_out',
  SESSION_DELETED = 'session_deleted',
  SESSION_QR_GENERATED = 'session_qr_generated',
  SESSION_CONNECTED = 'session_connected',
  SESSION_DISCONNECTED = 'session_disconnected',
  SESSION_TOKEN_REFRESHED = 'session_token_refreshed',

  // Message events
  MESSAGE_SENT = 'message_sent',
  MESSAGE_FAILED = 'message_failed',

  // Webhook events
  WEBHOOK_CREATED = 'webhook_created',
  WEBHOOK_DELETED = 'webhook_deleted',
  WEBHOOK_TRIGGERED = 'webhook_triggered',
  WEBHOOK_FAILED = 'webhook_failed',

  // Integration plugin-instance events
  INTEGRATION_INSTANCE_CREATED = 'integration_instance_created',
  INTEGRATION_INSTANCE_UPDATED = 'integration_instance_updated',
  INTEGRATION_INSTANCE_SECRET_REGENERATED = 'integration_instance_secret_regenerated',
  INTEGRATION_INSTANCE_DELETED = 'integration_instance_deleted',
  INTEGRATION_INSTANCE_REDRIVEN = 'integration_instance_redriven',

  // Infrastructure events (ADMIN-only operations on the infra module: credential-bearing config
  // mutation, server restart / Docker orchestration, and full-DB / storage export+import).
  INFRA_CONFIG_SAVED = 'infra_config_saved',
  INFRA_RESTART_REQUESTED = 'infra_restart_requested',
  INFRA_DATA_EXPORTED = 'infra_data_exported',
  INFRA_DATA_IMPORTED = 'infra_data_imported',
  INFRA_STORAGE_EXPORTED = 'infra_storage_exported',
  INFRA_STORAGE_IMPORTED = 'infra_storage_imported',

  // AI Workforce: partners (resellers) and agent hires.
  WORKFORCE_PARTNER_CREATED = 'workforce_partner_created',
  WORKFORCE_PARTNER_UPDATED = 'workforce_partner_updated',
  WORKFORCE_HIRE_CREATED = 'workforce_hire_created',
  WORKFORCE_HIRE_RENEWED = 'workforce_hire_renewed',
  WORKFORCE_HIRE_EDITED = 'workforce_hire_edited',
  WORKFORCE_HIRE_STOPPED = 'workforce_hire_stopped',
  WORKFORCE_CUSTOMER_DELETED = 'workforce_customer_deleted',
  WORKFORCE_PRICES_CHANGED = 'workforce_prices_changed',
  WORKFORCE_BILLING_CHANGED = 'workforce_billing_changed',

  // Instagram/Facebook agent: every outbound action (live, dry-run, blocked, held for a person).
  SOCIAL_OUTBOUND = 'social_outbound',
  // A long-lived Instagram token could not be refreshed and expires soon.
  SOCIAL_TOKEN_REFRESH_FAILED = 'social_token_refresh_failed',
  // A social post was approved or sent back for changes (by the agency or by the client's approval link).
  SOCIAL_POST_APPROVAL = 'social_post_approval',

  // Seller Hub: someone opened the copy of a paper.
  SELLER_DOCUMENT_VIEWED = 'seller_document_viewed',
  // Seller Hub: the business details, an application, a paper or a marketplace changed; old and new values, masked.
  SELLER_DATA_CHANGED = 'seller_data_changed',

  // Every API change (POST/PUT/PATCH/DELETE) and every failed API call, with its status.
  API_REQUEST = 'api_request',
  // Errors, warnings and info lines written by the server's own logger.
  SYSTEM_LOG = 'system_log',
}

export enum AuditSeverity {
  INFO = 'info',
  WARN = 'warn',
  ERROR = 'error',
}

@Entity('audit_logs')
export class AuditLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'varchar', length: 50 })
  action: AuditAction;

  @Column({ type: 'varchar', length: 10, default: AuditSeverity.INFO })
  severity: AuditSeverity;

  @Index()
  @Column({ type: 'varchar', length: 36, nullable: true })
  businessId: string | null;

  @Index()
  @Column({ type: 'varchar', length: 36, nullable: true })
  apiKeyId: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  apiKeyName: string | null;

  @Index()
  @Column({ type: 'varchar', length: 36, nullable: true })
  sessionId: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  sessionName: string | null;

  @Column({ type: 'varchar', length: 45, nullable: true })
  ipAddress: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  userAgent: string | null;

  @Column({ type: 'varchar', length: 10, nullable: true })
  method: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  path: string | null;

  @Column({ type: 'int', nullable: true })
  statusCode: number | null;

  // The "main" database connection is always SQLite (boot config),
  // so we use simple-json regardless of the user's data DB choice.
  @Column({ type: 'simple-json', nullable: true })
  metadata: Record<string, unknown> | null;

  @Column({ type: 'text', nullable: true })
  errorMessage: string | null;

  @Index()
  @CreateDateColumn()
  createdAt: Date;
}
