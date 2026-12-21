import { CallHandler, ExecutionContext, HttpException, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, catchError, tap, throwError } from 'rxjs';
import type { Request, Response } from 'express';
import { AuditService } from './audit.service';
import { AuditAction, AuditSeverity } from './entities/audit-log.entity';
import { getRequestActor } from '../../common/services/request-context';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
// High-volume machine traffic, already kept in Message Logs / metrics; reading the audit log itself.
const SKIPPED_PREFIXES = [
  '/api/health',
  '/api/metrics',
  '/api/cloud-api/webhook',
  '/api/social-automation/webhook',
  '/api/audit',
];

/** What to store for one finished API call, or null when it is not worth an audit row. */
export function auditRowFor(method: string, path: string, status: number): AuditSeverity | null {
  if (SKIPPED_PREFIXES.some(p => path.startsWith(p))) return null;
  if (status >= 500) return AuditSeverity.ERROR;
  if (status >= 400) return AuditSeverity.WARN;
  return READS.has(method) ? null : AuditSeverity.INFO;
}

/** Administration routes keep safe values and the made item's name; elsewhere a name may be a customer's. */
const ADMIN_PREFIXES = ['/api/businesses', '/api/auth/api-keys', '/api/plugins', '/api/infra', '/api/settings'];

/** Body fields whose values are safe to keep in the audit log; every other field is kept by name only. */
const SAFE_FIELDS = ['name', 'slug', 'plan', 'isActive', 'role', 'businessRole', 'apiKeyId', 'enabled', 'type', 'url'];

/** What a change touched (API-03): field names, safe values, the made item's id and name, an uploaded file. */
export function changeDetails(
  body: unknown,
  result?: unknown,
  file?: string,
): { fields: string[]; values?: Record<string, unknown>; result?: { id: unknown; name?: unknown }; file?: string } {
  const obj = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const out: ReturnType<typeof changeDetails> = { fields: Object.keys(obj).slice(0, 30) };
  const values: Record<string, unknown> = {};
  for (const k of SAFE_FIELDS) {
    const v = obj[k];
    if (v === undefined || (typeof v === 'object' && v !== null)) continue;
    // A URL keeps host and path only: tokens travel in query strings and fragments.
    values[k] =
      k === 'url' && typeof v === 'string'
        ? v.split(/[?#]/)[0].slice(0, 300)
        : typeof v === 'string'
          ? v.slice(0, 200)
          : v;
  }
  if (Object.keys(values).length) out.values = values;
  const r = result && typeof result === 'object' ? (result as Record<string, unknown>) : undefined;
  if (r && (typeof r.id === 'string' || typeof r.id === 'number')) {
    out.result = { id: r.id, ...(typeof r.name === 'string' ? { name: r.name.slice(0, 200) } : {}) };
  }
  if (file) out.file = file.slice(0, 200);
  return out;
}

/**
 * Writes one Audit Log row for every API change (POST/PUT/PATCH/DELETE) and every failed call: who,
 * what, the status and how long it took. Requests refused by the API-key guard never reach here; the
 * guard audits those itself.
 */
@Injectable()
export class AuditTrailInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    const method = (req.method ?? 'GET').toUpperCase();
    const path = (req.originalUrl ?? req.url ?? '').split('?')[0];
    // The request's async context is gone by the time the response finishes, so take the actor now.
    const actor = getRequestActor();
    const params = (req.params ?? {}) as Record<string, string | undefined>;
    const start = Date.now();
    let error: string | undefined;
    let result: unknown;
    let done = false;

    const write = () => {
      if (done) return;
      done = true;
      const status = res.statusCode;
      const severity = auditRowFor(method, path, status);
      if (!severity) return;
      void this.audit.log(
        AuditAction.API_REQUEST,
        {
          apiKeyId: actor?.apiKeyId,
          apiKeyName: actor?.apiKeyName,
          businessId: actor?.businessId,
          ipAddress: actor?.ipAddress ?? req.ip,
          userAgent: req.headers['user-agent']?.slice(0, 500),
          sessionId: (params.sessionId ?? (path.startsWith('/api/sessions/') ? params.id : undefined))?.slice(0, 36),
          method,
          path: path.slice(0, 500),
          statusCode: status,
          metadata: {
            durationMs: Date.now() - start,
            ...(READS.has(method)
              ? {}
              : ADMIN_PREFIXES.some(p => path.startsWith(p))
                ? changeDetails(
                    req.body,
                    result,
                    (req as Request & { file?: { originalname?: string } }).file?.originalname,
                  )
                : { fields: changeDetails(req.body).fields }),
          },
          ...(error ? { errorMessage: error.slice(0, 2000) } : {}),
        },
        severity,
      );
    };
    res.on('finish', write);
    res.on('close', write);

    return next.handle().pipe(
      tap(value => {
        result = value;
      }),
      catchError((err: unknown) => {
        error =
          err instanceof HttpException
            ? JSON.stringify(err.getResponse())
            : err instanceof Error
              ? err.message
              : String(err);
        return throwError(() => err);
      }),
    );
  }
}
