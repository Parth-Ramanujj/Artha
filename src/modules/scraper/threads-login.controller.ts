import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { constantTimeEqual } from '../../common/security/constantTimeEqual';
import { Public } from '../auth/decorators/auth.decorators';
import { dashboardBaseFor, parseCookieValue, serverOriginFor } from '../integrations/google/google.controller';
import { ScraperThreadsService } from './scraper-threads.service';

const PATH = 'threads-login';
const COOKIE = 'artha_threads_login';

/** Where Threads sends the browser back to: the "Redirect callback URL" of the Meta app. */
export const threadsRedirectUri = (req: Request) => `${serverOriginFor(req)}/api/${PATH}/callback`;

/** Ties a sign-in to the browser that started it, so nobody can be led into connecting their Threads to another's Artha. */
export function setThreadsCookie(req: Request, res: Response, state: string): void {
  res.cookie(COOKIE, state, {
    httpOnly: true,
    sameSite: 'lax',
    path: `/api/${PATH}`,
    maxAge: 10 * 60_000,
    secure: serverOriginFor(req).startsWith('https://'),
  });
}

/** What Meta itself calls. Public: a sign-in is proved by its one-time state and cookie, the other two by Meta's signature. */
@ApiTags('scraper')
@Controller(PATH)
export class ThreadsLoginController {
  constructor(private readonly threads: ScraperThreadsService) {}

  @Get('callback')
  @Public()
  @ApiOperation({ summary: 'Where Threads sends the browser after its sign-in (not for direct use)' })
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error_description') error: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const cookie = parseCookieValue(req, COOKIE);
    res.clearCookie(COOKIE, { path: `/api/${PATH}` });
    const failed = (message: string) =>
      res.redirect(`${dashboardBaseFor(req)}/scraping?${new URLSearchParams({ threads: message })}`);
    if (error || typeof code !== 'string' || typeof state !== 'string')
      return failed(typeof error === 'string' ? error : 'The sign-in was cancelled.');
    if (!cookie || !constantTimeEqual(cookie, state))
      return failed('Finish the sign-in in the same browser that started it. Press Connect Threads again.');
    try {
      // Threads adds "#_" to the code.
      const { returnTo } = await this.threads.finish(code.replace(/#_$/, ''), state);
      return res.redirect(`${returnTo}/scraping`);
    } catch (err) {
      return failed((err as Error).message);
    }
  }

  @Post('deauthorize')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Meta says a person removed Artha from their Threads account: the login is deleted' })
  async deauthorize(@Body('signed_request') signed: unknown) {
    await this.threads.forget(signed);
    return { success: true };
  }

  @Post('delete')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Meta asks to delete a person's Threads data: the login is deleted" })
  async delete(@Body('signed_request') signed: unknown, @Req() req: Request) {
    const code = await this.threads.forget(signed);
    return {
      url: `${serverOriginFor(req)}/privacy-policy.html?code=${code}#facebook-threads`,
      confirmation_code: code,
    };
  }
}
