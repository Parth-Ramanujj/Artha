import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BrowserCall } from './browserCall.ts';

test('a call left while the microphone question is open never starts', async () => {
  let allow!: (stream: unknown) => void;
  let stopped = 0;
  let sockets = 0;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { mediaDevices: { getUserMedia: () => new Promise(resolve => (allow = resolve)) } },
  });
  class FakeContext {
    resume = async () => undefined;
    close = async () => undefined;
  }
  class FakeSocket {
    static OPEN = 1;
    constructor() {
      sockets++;
    }
  }
  Object.assign(globalThis, { AudioContext: FakeContext, WebSocket: FakeSocket });

  const noop = () => undefined;
  const call = new BrowserCall('ws://x', 't', { onState: noop, onTurn: noop, onAgentSpeaking: noop });
  const started = call.start();
  call.hangup();
  allow({ getTracks: () => [{ stop: () => stopped++ }] });
  await started;
  assert.equal(stopped, 1, 'the microphone is switched off');
  assert.equal(sockets, 0, 'nothing is dialled');
});
