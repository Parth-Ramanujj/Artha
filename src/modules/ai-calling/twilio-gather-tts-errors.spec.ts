import { EventEmitter } from 'events';
import { DEFAULT_AGENT } from './call-brain';
import { DEFAULT_PROVIDERS } from './provider-settings';
import * as router from './speech-router';
import { TwilioGatherService } from './twilio-gather.service';

/** A voice engine that reports the same failure twice, as Sarvam does (message, then socket close). */
let crashed: unknown;
class FailingTts extends EventEmitter {
  say(): void {
    // Later, like a real socket: an error nobody listens for would then stop the whole process.
    setImmediate(() => {
      try {
        this.emit('error', new Error('quota'));
        this.emit('error', new Error('socket closed'));
      } catch (err) {
        crashed = err;
      }
    });
  }
  setStyle(): void {}
  reset(): void {}
  close(): void {}
}

it('falls back to <Say> when the voice engine reports two errors, instead of crashing the process', async () => {
  jest.spyOn(router, 'speechFactoryFor').mockReturnValue({ stt: jest.fn(), tts: () => new FailingTts() } as never);
  const providers = {
    resolve: () => Promise.resolve({ config: DEFAULT_PROVIDERS, secrets: { SARVAM_API_KEY: 'x' } }),
    config: () => Promise.resolve(DEFAULT_PROVIDERS),
  };
  const gather = new TwilioGatherService(
    { update: jest.fn() } as never,
    { findOne: () => Promise.resolve({ ...DEFAULT_AGENT, id: 'a' }) } as never,
    { tokens: { callKey: () => 'k' } } as never,
    {} as never,
    providers as never,
  );
  const xml = await gather.startCall({ id: 'c1', agentId: 'a', contactName: null } as never, 'https://x.test');
  expect(crashed).toBeUndefined();
  expect(xml).toContain('<Say');
  expect(xml).not.toContain('<Play>');
  jest.restoreAllMocks();
});
