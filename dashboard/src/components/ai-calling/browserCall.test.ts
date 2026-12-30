import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BrowserCall, decodeMulaw, toPhoneSound } from './browserCall.ts';

test('a quiet voice file becomes a clear 8 kHz phone sound of the same length', async () => {
  const rate = 48000;
  const quiet = Float32Array.from({ length: rate * 2 }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 300 * i) / rate));
  class FakeContext {
    decodeAudioData = async () => ({ sampleRate: rate, getChannelData: () => quiet });
    close = async () => undefined;
  }
  Object.assign(globalThis, { AudioContext: FakeContext });
  const { audio, seconds } = await toPhoneSound(new Blob(['x']));
  const heard = Array.from(atob(audio), char => decodeMulaw(char.charCodeAt(0)));
  assert.equal(seconds, 2);
  assert.equal(heard.length, 16000);
  const peak = Math.max(...heard);
  assert.ok(peak > 0.85 && peak <= 0.95, `peak ${peak}`);
});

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
