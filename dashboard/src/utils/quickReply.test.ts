import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fillQuickReply, shortcutLabel } from './quickReply.ts';

describe('quick replies', () => {
  it('fills the variables from the open chat', () => {
    const text = fillQuickReply(
      'Hi {{name}} ({{ Phone }}), today is {{date}}. {{other}}',
      { name: 'Asha', phone: '+91 98765 43210' },
      new Date(2026, 11, 16),
    );
    assert.equal(text, 'Hi Asha (+91 98765 43210), today is 16 December 2026. {{other}}');
  });

  it('never shows a placeholder or a phone number as the name', () => {
    assert.equal(fillQuickReply('Hi {{name}}'), 'Hi there');
    assert.equal(fillQuickReply('Hi {{name}}', { name: '+91 98765 43210' }), 'Hi there');
  });

  it('shows one slash before a shortcut', () => {
    assert.equal(shortcutLabel('/welcome'), '/welcome');
    assert.equal(shortcutLabel('welcome'), '/welcome');
  });
});
