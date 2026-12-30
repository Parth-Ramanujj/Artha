import {
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { constantTimeEqual } from '../../../common/security/constantTimeEqual';
import { Public } from '../../auth/decorators/auth.decorators';
import { dashboardBaseFor, parseCookieValue, serverOriginFor } from '../../integrations/google/google.controller';
import { SellerTickService } from '../seller-tick.service';
import { AdapterError } from './adapter';
import { SellerConnectionsService } from './seller-connections.service';

const PATH = 'seller-callback';
const COOKIE = 'artha_seller_login';

/** The callback address of a marketplace login: the seller enters it at the marketplace. */
export const loginRedirectUri = (req: Request) => (adapterId: string) =>
  `${serverOriginFor(req)}/api/${PATH}/${adapterId}`;

/** Ties a login to the browser that started it, so nobody can be led into connecting their shop to another's Artha. */
export function setLoginCookie(req: Request, res: Response, state: string): void {
  res.cookie(COOKIE, state, {
    httpOnly: true,
    sameSite: 'lax',
    path: `/api/${PATH}`,
    maxAge: 10 * 60_000,
    secure: serverOriginFor(req).startsWith('https://'),
  });
}

/** Public: the timer of a server that sleeps, and the page a marketplace login comes back to. Each checks its own secret. */
@ApiTags('seller-hub')
@Controller(PATH)
export class SellerCallbackController {
  constructor(
    private readonly connections: SellerConnectionsService,
    private readonly timer: SellerTickService,
  ) {}

  @Post('tick')
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Do the background work of the Seller Hub now (Bearer SELLER_HUB_CRON_SECRET)' })
  async tick(@Req() req: Request) {
    const expected = process.env.SELLER_HUB_CRON_SECRET?.trim();
    if (!expected) throw new NotFoundException();
    const sent = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim();
    if (!constantTimeEqual(sent, expected)) throw new ForbiddenException('Wrong secret');
    await this.timer.runAll();
    return { ok: true };
  }

  @Get('etsy')
  @Public()
  @ApiOperation({ summary: 'Where Etsy sends the browser after its login (not for direct use)' })
  async etsy(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error_description') error: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const cookie = parseCookieValue(req, COOKIE);
    res.clearCookie(COOKIE, { path: `/api/${PATH}` });
    const back = (origin: string, answer: Record<string, string>) =>
      res.redirect(`${origin}/seller-hub?${new URLSearchParams({ tab: 'connections', ...answer })}`);
    const failed = (message: string) => back(dashboardBaseFor(req), { loginError: message });
    if (error || typeof code !== 'string' || typeof state !== 'string')
      return failed(typeof error === 'string' ? error.slice(0, 200) : 'The login was cancelled.');
    if (!cookie || !constantTimeEqual(cookie, state))
      return failed('Finish the login in the same browser that started it. Press Log in again.');
    try {
      const { returnTo } = await this.connections.finishLogin('etsy', code, state);
      return back(returnTo, { login: 'done' });
    } catch (err) {
      const known = err instanceof AdapterError || (err as { getStatus?: () => number }).getStatus;
      return failed(known ? (err as Error).message : 'The login did not work. Press Log in again.');
    }
  }
}
