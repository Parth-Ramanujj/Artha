import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Body,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SkipThrottle } from '@nestjs/throttler';
import * as express from 'express';
import { createLogger } from '../../common/services/logger.service';
import { Public } from '../auth/decorators/auth.decorators';
import { CloudApiWebhookService } from './cloud-api-webhook.service';

// Meta delivers from a few shared IPs, so per-IP throttling would 429 real traffic bursts;
// HMAC signature validation is the guard here. Our throttlers are named, and a bare @SkipThrottle()
// only skips one called "default".
@SkipThrottle({ short: true, medium: true, long: true })
@Controller('cloud-api/webhook')
export class CloudApiWebhookController {
  private readonly logger = createLogger('CloudApiWebhookController');
  private readonly verifyToken: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly webhookService: CloudApiWebhookService,
  ) {
    this.verifyToken = this.configService.get<string>('engine.cloudApi.verifyToken') ?? '';
  }

  @Public()
  @Get()
  verify(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
    @Res() res: express.Response,
  ): void {
    if (mode === 'subscribe' && this.verifyToken && token === this.verifyToken) {
      this.logger.log('Cloud API webhook verified', {
        action: 'cloud_api_webhook_verified',
      });
      res.status(HttpStatus.OK).send(challenge);
    } else {
      this.logger.warn('Cloud API webhook verification failed', {
        action: 'cloud_api_webhook_verify_failed',
      });
      res.status(HttpStatus.FORBIDDEN).send('Verification failed');
    }
  }

  @Public()
  @Post()
  @HttpCode(HttpStatus.OK)
  receive(@Body() body: Record<string, unknown>, @Req() req: express.Request): string {
    const rawBody = (req as express.Request & { rawBody?: Buffer }).rawBody;
    const signature = req.headers['x-hub-signature-256'] as string;
    const problem = this.webhookService.signatureProblem(rawBody ?? Buffer.alloc(0), signature);
    if (problem) {
      this.webhookService.recordRejected(problem, body ?? {});
      throw new ForbiddenException('Invalid webhook signature');
    }

    if (!body || typeof body !== 'object' || !Array.isArray(body.entry)) {
      throw new BadRequestException('Not a WhatsApp webhook');
    }
    this.webhookService.dispatchToAdapters(body);

    return 'OK';
  }
}
