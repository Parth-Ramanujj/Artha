import { Controller, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/auth.decorators';
import { SalesAgentService } from './sales-agent.service';

const page = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title></head>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:30rem;margin:15vh auto;padding:0 1rem;text-align:center">
<h1 style="font-size:1.4rem">${title}</h1>${body}</body></html>`;

/** The unsubscribe link in sales emails. Public: the prospect's random id in the link is the only key. */
@ApiTags('sales-agent')
@Controller('sales-agent/unsubscribe')
export class SalesUnsubscribeController {
  constructor(private readonly agent: SalesAgentService) {}

  // Only asks: mail scanners open every link in an email, and that must not unsubscribe anybody.
  @Public()
  @Get(':id')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @ApiOperation({ summary: 'Page behind the unsubscribe link of a sales email' })
  ask(@Param('id', ParseUUIDPipe) _id: string): string {
    return page(
      'Stop these emails?',
      `<form method="post"><button style="font:inherit;padding:.6rem 1.4rem;cursor:pointer">Unsubscribe</button></form>`,
    );
  }

  /** The page's button, and the one-click request mail apps send themselves (RFC 8058). */
  @Public()
  @Post(':id')
  @HttpCode(HttpStatus.OK)
  @Header('Content-Type', 'text/html; charset=utf-8')
  @ApiOperation({ summary: 'Unsubscribe the person this sales email went to' })
  async unsubscribe(@Param('id', ParseUUIDPipe) id: string): Promise<string> {
    await this.agent.unsubscribe(id);
    return page('You are unsubscribed', '<p>You will not get more of these messages.</p>');
  }
}
