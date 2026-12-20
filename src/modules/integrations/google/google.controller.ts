import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { RequireActiveBusiness } from '../../auth/guards/business-scope.guard';
import {
  CurrentApiKey,
  Public,
  RequireRole,
  RequireUnscopedKey,
  OwnBusinessAdmin,
} from '../../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../../auth/entities/api-key.entity';
import { isCustomerKey } from '../../auth/features';
import { BusinessService } from '../../business/business.service';
import { NO_DASHBOARD, sendConnectResult } from '../../../common/utils/connect-result-page';
import { Integration } from '../entities/integration.entity';
import {
  GOOGLE_SERVICES,
  GoogleServiceId,
  GoogleWorkspaceService,
  googleServiceForType,
  isLoopback,
} from './google-workspace.service';
import { IntegrationService } from '../integration.service';

export const GOOGLE_OAUTH_COOKIE = 'artha_google_oauth';

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

function parseCookieValue(req: Request, name: string): string | undefined {
  const raw = req.headers.cookie;
  if (!raw) return undefined;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return undefined;
}

export function setOauthBrowserCookie(res: Response, token: string, origin: string) {
  res.cookie(GOOGLE_OAUTH_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/api/google/oauth',
    maxAge: 10 * 60 * 1000,
    secure: origin.startsWith('https://'),
  });
}

/**
 * Where to send the user after Google: the dashboard they started from, if it is localhost or the
 * configured DASHBOARD_URL. Anything else falls back to DASHBOARD_URL, so a foreign page can't redirect us.
 */
export function returnOriginFor(req: Request): string {
  const fallback = dashboardBaseFor(req);
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  if (!origin) return fallback;
  try {
    const u = new URL(origin);
    const configured = fallback ? new URL(fallback).origin : '';
    return isLoopback(u.origin) || u.origin === configured || u.origin === serverOriginFor(req) ? u.origin : fallback;
  } catch {
    return fallback;
  }
}

/** This server's public origin, from the Host header (only honoring X-Forwarded-Host when TRUSTED_PROXIES is set). */
export function serverOriginFor(req: Request): string {
  const first = (v: unknown) =>
    String(Array.isArray(v) ? v[0] : (v ?? ''))
      .split(',')[0]
      .trim();
  const trustForwarded = Boolean(process.env.TRUSTED_PROXIES?.trim());
  const host = (trustForwarded ? first(req.headers['x-forwarded-host']) : '') || first(req.headers.host);
  const proto = first(req.headers['x-forwarded-proto']) || req.protocol || 'http';
  return host ? `${proto}://${host}` : '';
}

/**
 * DASHBOARD_URL, unless it still says localhost while this request reached a public host (an env file
 * copied to production): then the server's own origin, so the user is never sent to their own machine.
 */
export function dashboardBaseFor(req: Request): string {
  const configured = (process.env.DASHBOARD_URL ?? '').replace(/\/$/, '');
  const server = serverOriginFor(req);
  return (!configured || isLoopback(configured)) && server && !isLoopback(server) ? server : configured;
}

/** Starts "Sign in with Google" and runs test calls. Admin keys only (they connect a whole account). */
@ApiTags('google')
@Controller('google')
@RequireActiveBusiness()
export class GoogleController {
  constructor(
    private readonly google: GoogleWorkspaceService,
    private readonly integrations: IntegrationService,
  ) {}

  @Get(':id/sheet-preview')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Column headers and first rows of a sheet tab' })
  async sheetPreview(
    @CurrentApiKey() apiKey: { businessId?: string },
    @Param('id', ParseUUIDPipe) id: string,
    @Query('spreadsheetId') spreadsheetId: string,
    @Query('sheetName') sheetName?: string,
  ) {
    const integration: Integration = await this.integrations.findOne(id, apiKey.businessId ?? '');
    return this.google.sheetPreview(integration, { spreadsheetId: String(spreadsheetId ?? ''), sheetName });
  }

  @Post(':id/lookup')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Find a row in a sheet by key, to preview a Sheets lookup' })
  async lookup(
    @CurrentApiKey() apiKey: { businessId?: string },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { spreadsheetId?: string; sheetName?: string; keyColumn?: string; value?: string },
  ) {
    const integration: Integration = await this.integrations.findOne(id, apiKey.businessId ?? '');
    return this.google.lookupRow(integration, {
      spreadsheetId: String(body?.spreadsheetId ?? ''),
      sheetName: body?.sheetName,
      keyColumn: body?.keyColumn,
      value: String(body?.value ?? ''),
    });
  }

  @Get(':id/spreadsheets')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'List the Google Sheets in the connected account' })
  async spreadsheets(@CurrentApiKey() apiKey: { businessId?: string }, @Param('id', ParseUUIDPipe) id: string) {
    const integration: Integration = await this.integrations.findOne(id, apiKey.businessId ?? '');
    return { files: await this.google.listSpreadsheets(integration) };
  }

  @Get('status')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Whether Google sign-in is configured on this server' })
  status() {
    return this.google.status();
  }

  @Post('oauth/start')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Get the Google consent URL for the chosen services' })
  start(
    @CurrentApiKey() apiKey: ApiKey,
    @Body() body: { services?: unknown; integrationId?: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const serverOrigin = serverOriginFor(req);
    const { url, state, browserToken } = this.google.startAuth(
      apiKey.businessId ?? '',
      { services: body?.services, integrationId: body?.integrationId ?? null },
      // An agent key has no Artha dashboard to land on: the callback shows a "done" page instead.
      isCustomerKey(apiKey) ? NO_DASHBOARD : returnOriginFor(req),
      serverOrigin,
    );
    setOauthBrowserCookie(res, browserToken, serverOrigin);
    if (isCustomerKey(apiKey) && serverOrigin) {
      return { url: `${serverOrigin}/api/google/oauth/confirm?state=${encodeURIComponent(state)}` };
    }
    return { url };
  }

  @Post(':id/test')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Check the Google connection, or run one read or test call for a service' })
  async test(
    @CurrentApiKey() apiKey: { businessId?: string },
    @Param('id', ParseUUIDPipe) id: string,
    @Body()
    body: {
      service?: GoogleServiceId;
      to?: string;
      spreadsheetId?: string;
      range?: string;
      subject?: string;
      text?: string;
    },
  ) {
    const businessId = apiKey.businessId ?? '';
    const integration: Integration = await this.integrations.findOne(id, businessId);
    const service = body?.service ?? googleServiceForType(integration.type) ?? undefined;
    if (!service) return this.google.verify(integration);

    switch (service) {
      case 'gmail': {
        const to = (body.to ?? '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to))
          throw new BadRequestException('Enter a valid email address to send the test to');
        const info = await this.google.gmailSend(integration, {
          to,
          subject: String(body.subject || 'Test email from Artha').slice(0, 200),
          text: String(body.text || 'This is a test email. Your Google (Gmail) connection is working.').slice(0, 20000),
        });
        return { success: true, messageId: info.id };
      }
      case 'calendar': {
        const res = await this.google.calendarUpcoming(integration, 3);
        const events = Array.isArray(res.items) ? (res.items as Array<{ summary?: string }>) : [];
        return { success: true, message: `Found ${events.length} upcoming event(s)` };
      }
      case 'drive': {
        const res = await this.google.driveFiles(integration, 5);
        const files = Array.isArray(res.files) ? res.files : [];
        return { success: true, message: `Drive reachable (${files.length} file(s) listed)` };
      }
      case 'sheets': {
        const spreadsheetId = (body.spreadsheetId ?? '').trim();
        const range = (body.range ?? 'Sheet1').trim() || 'Sheet1';
        const res = await this.google.sheetsAppend(integration, spreadsheetId, range, [
          new Date().toISOString(),
          'Artha connection test',
        ]);
        return {
          success: true,
          message: `Test row added to ${String((res.updates as { updatedRange?: string })?.updatedRange ?? range)}`,
        };
      }
      case 'business': {
        const accounts = await this.google.gbpAccounts(integration);
        return { success: true, message: `Found ${accounts.length} Business Profile account(s)` };
      }
      case 'youtube': {
        const channel = await this.google.youtubeChannel(integration);
        return { success: true, message: `Connected to YouTube channel ${channel.title || channel.id}` };
      }
      default:
        throw new BadRequestException('Unknown Google service');
    }
  }
}

/**
 * Google sends the browser back here after the user approves. It is public because Google calls it
 * directly; a short-lived HttpOnly cookie plus the one-time state value tie it to the browser and
 * business that started (or confirmed) the flow.
 */
@ApiTags('google')
@Controller('google/oauth')
export class GoogleOAuthCallbackController {
  constructor(
    private readonly google: GoogleWorkspaceService,
    private readonly businesses: BusinessService,
  ) {}

  @Get('confirm')
  @Public()
  @ApiOperation({ summary: 'Confirm connecting Google for a business (cross-device partner flow)' })
  async confirmPage(@Query('state') state: string | undefined, @Res() res: Response) {
    const info = state ? this.google.pendingConfirmInfo(state) : null;
    if (!info) {
      return sendConnectResult(res, 'Google', 'This sign-in link has expired. Start the connection again.');
    }
    const bizName = (info.businessId ? await this.businesses.nameOf(info.businessId) : null) || 'Artha workspace';
    const serviceLabel = GOOGLE_SERVICES[info.service].label;
    return res
      .status(200)
      .type('html')
      .send(
        `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
          `<title>Connect Google</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;text-align:center">` +
          `<h1 style="font-size:1.35rem">Connect ${escapeHtml(serviceLabel)}</h1>` +
          `<p><strong>${escapeHtml(bizName)}</strong> requested access to <strong>${escapeHtml(serviceLabel)}</strong>.</p>` +
          `<form method="POST" action="/api/google/oauth/confirm?state=${encodeURIComponent(state ?? '')}">` +
          `<button type="submit" style="padding:0.75rem 1.5rem;font-size:1rem;cursor:pointer">Continue to Google</button>` +
          `</form></body></html>`,
      );
  }

  @Post('confirm')
  @Public()
  @ApiOperation({ summary: 'Confirm and forward to Google consent (sets browser binding cookie)' })
  confirmSubmit(@Query('state') state: string | undefined, @Req() req: Request, @Res() res: Response) {
    const info = state ? this.google.pendingConfirmInfo(state) : null;
    if (!info) {
      return sendConnectResult(res, 'Google', 'This sign-in link has expired. Start the connection again.');
    }
    setOauthBrowserCookie(res, info.browserToken, serverOriginFor(req));
    return res.redirect(info.authUrl);
  }

  @Get('callback')
  @Public()
  @ApiOperation({ summary: 'Google OAuth redirect target (not for direct use)' })
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const fallback = dashboardBaseFor(req);
    const noDashboard = !!state && this.google.returnToOf(state) === NO_DASHBOARD;
    const cookieToken = parseCookieValue(req, GOOGLE_OAUTH_COOKIE);
    res.clearCookie(GOOGLE_OAUTH_COOKIE, { path: '/api/google/oauth' });
    if (error || !code || !state) {
      if (noDashboard) return sendConnectResult(res, 'Google', error ?? 'Sign-in was cancelled');
      return res.redirect(
        `${fallback}/integrations?google=error&message=${encodeURIComponent(error ?? 'Sign-in was cancelled')}`,
      );
    }
    try {
      this.google.verifyCallbackBrowser(state, cookieToken);
    } catch (err) {
      return sendConnectResult(res, 'Google', (err as Error).message);
    }
    try {
      const { returnTo } = await this.google.completeAuth(code, state);
      if (returnTo === NO_DASHBOARD) return sendConnectResult(res, 'Google');
      return res.redirect(`${returnTo || fallback}/integrations?google=connected`);
    } catch (err) {
      if (noDashboard) return sendConnectResult(res, 'Google', (err as Error).message);
      return res.redirect(
        `${fallback}/integrations?google=error&message=${encodeURIComponent((err as Error).message)}`,
      );
    }
  }
}
