import 'reflect-metadata';
import { readdirSync, statSync } from 'fs';
import { join } from 'path';
import { ROUTE_ARGS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RefreshAccessTokenDto } from '../../modules/session/dto';
import { SaveProviderSecretDto } from '../../modules/ai-calling/dto/ai-calling.dto';
import { TestEmailDto } from '../../modules/integrations/dto/integration.dto';

/**
 * A @Body() typed as an inline object or Record reflects as Object, so the global ValidationPipe checks nothing.
 * Every body is a DTO class unless it is listed here with the reason it is safe without one (SEC-05).
 */
const RAW_BODY_ALLOWED: Record<string, string> = {
  // Callbacks from phone companies, Meta and Telegram: their own shape; signature, call key or token checked.
  'AiCallingTwilioController.twiml': 'Twilio form post',
  'AiCallingTwilioController.gatherTurn': 'Twilio form post',
  'AiCallingTwilioController.streamStatus': 'Twilio form post',
  'AiCallingTwilioController.status': 'Twilio form post',
  'AiCallingVoiceController.plivoAnswer': 'Plivo callback',
  'AiCallingVoiceController.status': 'Plivo/Exotel callback',
  'CloudApiWebhookController.receive': 'Meta webhook',
  'SocialWebhookController.receive': 'Meta webhook',
  'SocialWebhookController.receiveTelegram': 'Telegram webhook',
  // Super-admin restore of a whole backup or export file, read by the import services.
  'AuthController.importAll': 'credentials import file',
  'InfraController.importData': 'database backup file',
  // Free-form settings type-checked and capped field by field in the service.
  'AiCallingController.saveProviders': 'sanitizeProviders',
  'GoogleBusinessController.updateConfig': 'GoogleBusinessService.updateConfig str()/caps',
  'YoutubeStudioController.saveSettings': 'sanitizeSettings',
  // Each field read with typeof/String()/isUUID in the handler or service.
  'GoogleBusinessController.publishAll': 'isUUID list check',
  'GoogleBusinessController.saveDraft': 'String()',
  'GoogleBusinessController.publish': 'typeof',
  'GoogleBusinessController.skip': 'boolean compare',
  'GoogleBusinessController.requestReviews': 'typeof + service caps',
  'GoogleBusinessController.writePost': 'String()',
  'GoogleBusinessController.createPost': 'service str()/caps',
  'GoogleController.start': 'startAuth parses services',
  'SocialWebhookController.approveDecision': 'typeof + slice',
};

function files(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) files(path, out);
    else if (path.endsWith('.controller.ts')) out.push(path);
  }
  return out;
}

type Ctor = { name: string; prototype: Record<string, unknown> };

describe('request bodies are validated DTOs', () => {
  it('no route takes an untyped @Body() unless it is on the reviewed list', () => {
    const raw: string[] = [];
    for (const file of files(join(__dirname, '..', '..'))) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require(file) as Record<string, unknown>;
      for (const value of Object.values(mod)) {
        if (typeof value !== 'function' || Reflect.getMetadata(PATH_METADATA, value) === undefined) continue;
        const ctor = value as unknown as Ctor;
        for (const method of Object.getOwnPropertyNames(ctor.prototype)) {
          const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, ctor, method) ?? {}) as Record<
            string,
            { index: number; data?: unknown }
          >;
          const types = (Reflect.getMetadata('design:paramtypes', ctor.prototype, method) ?? []) as unknown[];
          for (const [key, arg] of Object.entries(args)) {
            if (!key.startsWith(`${RouteParamtypes.BODY}:`) || arg.data !== undefined) continue;
            if (types[arg.index] === Object || types[arg.index] === undefined) raw.push(`${ctor.name}.${method}`);
          }
        }
      }
    }
    const unexpected = raw.filter(r => !(r in RAW_BODY_ALLOWED));
    expect(unexpected).toEqual([]);
    // A listed route that now has a DTO should come off the list.
    expect(Object.keys(RAW_BODY_ALLOWED).filter(r => !raw.includes(r))).toEqual([]);
  });

  it.each([
    ['RefreshAccessTokenDto', RefreshAccessTokenDto, { accessToken: 123 }],
    ['SaveProviderSecretDto', SaveProviderSecretDto, { value: { a: 1 } }],
    ['TestEmailDto', TestEmailDto, { to: ['x@y.z'] }],
  ] as const)('%s refuses a value that is not text', async (_n, dto, body) => {
    expect((await validate(plainToInstance(dto as new () => object, body))).length).toBeGreaterThan(0);
  });
});
