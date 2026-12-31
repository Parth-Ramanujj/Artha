import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SocialAccount, SocialCommentLog, SocialCommentRule, SocialPost } from '../../types/socialAutomation';
import {
  accountForm,
  accountsFor,
  accountUpdatePayload,
  canPublishPost,
  commentEvent,
  EMPTY_RULE,
  fromLocalInput,
  postEditError,
  postEditForm,
  postEvent,
  postOutcome,
  postUpdatePayload,
  ruleError,
  ruleInput,
  toLocalInput,
} from './socialLogic.ts';

const post = (p: Partial<SocialPost>) =>
  ({
    platform: 'instagram',
    caption: 'Hi',
    mediaUrl: 'https://x.test/a.jpg',
    mediaType: 'IMAGE',
    status: 'draft',
    scheduledAt: null,
    error: null,
    ...p,
  }) as SocialPost;
const acc = (a: Partial<SocialAccount>) =>
  ({
    id: 'a',
    platform: 'instagram',
    accountName: 'Shop',
    accountId: '111111',
    pageId: '222222',
    ...a,
  }) as SocialAccount;
const log = (l: Partial<SocialCommentLog>) =>
  ({ platform: 'instagram', fromUserName: 'asha', commentText: 'price?', error: null, ...l }) as SocialCommentLog;
const dmRule = { id: 'r', name: 'Price', autoDm: true, autoDmTemplate: 'Hi' } as SocialCommentRule;
const all = (l: Partial<SocialCommentLog>) => {
  const e = commentEvent(log(l), [dmRule]);
  return { ...e, text: [e.title, ...e.lines].join(' | ') };
};

test('local time survives the round trip', () => {
  const iso = '2027-03-05T04:07:00.000Z';
  assert.equal(fromLocalInput(toLocalInput(iso)), iso);
  const d = new Date(iso);
  assert.equal(Number(toLocalInput(iso).slice(11, 13)), d.getHours()); // the viewer's hour, not UTC's
  assert.equal(toLocalInput(null), '');
  assert.equal(fromLocalInput(''), null);
});

test('a split YouTube part (stored in Artha) can be edited; a new link must be https', () => {
  const part = post({ platform: 'youtube', mediaType: 'VIDEO', mediaUrl: 'storage:youtube-parts/b/j/part-001.mp4' });
  const form = { ...postEditForm(part), caption: 'New title' };
  assert.equal(postEditError(part, form), null);
  assert.deepEqual(postUpdatePayload(part, form), { caption: 'New title', scheduledAt: null });
  assert.match(postEditError(part, { ...form, mediaUrl: 'http://x.test/a.mp4' }) ?? '', /https/);
});

test('a comma inside a regex quantifier does not cut the pattern in two', () => {
  const rule = { ...EMPTY_RULE, matchType: 'regex' as const, keywords: '\\d{2,4} rs, price' };
  assert.deepEqual(ruleInput(rule).keywords, ['\\d{2,4} rs', 'price']);
});

test('a returned post says what really happened', () => {
  assert.deepEqual(postOutcome(post({ status: 'published', platform: 'x' })), {
    ok: true,
    text: 'Post published on X.',
  });
  assert.match(postOutcome(post({ status: 'draft', error: 'Dry run: not published.' })).text, /Test mode/);
  const unknown = postOutcome(post({ status: 'unknown', error: 'x' }));
  assert.equal(unknown.ok, false);
  assert.match(unknown.text, /Look at your Instagram account first/);
  assert.match(
    postOutcome(post({ status: 'scheduled', error: 'Not published: Shop is paused' })).text,
    /stays scheduled.*Shop is paused/,
  );
  assert.match(postOutcome(post({ status: 'failed', error: 'bad token' })).text, /Publishing failed: bad token/);
  assert.match(postOutcome(post({ approval: 'pending' })).text, /Approvals/);
});

test('only a post that the server would accept can be published', () => {
  assert.equal(canPublishPost(post({})), true);
  assert.equal(canPublishPost(post({ approval: 'pending' })), false);
  assert.equal(canPublishPost(post({ status: 'unknown' })), false);
});

test('editing a post sends only what changed, and the time', () => {
  const p = post({});
  const form = postEditForm(p);
  assert.deepEqual(postUpdatePayload(p, form), { scheduledAt: null });
  assert.deepEqual(postUpdatePayload(p, { ...form, caption: 'New', altText: 'A cake' }), {
    caption: 'New',
    altText: 'A cake',
    scheduledAt: null,
  });
  const x = post({ platform: 'x', mediaUrl: '' });
  assert.deepEqual(postUpdatePayload(x, { ...postEditForm(x), caption: 'Yo' }), { caption: 'Yo', scheduledAt: null });
  assert.equal(postEditError(x, postEditForm(x)), null);
  assert.match(postEditError(p, { ...form, mediaUrl: '' }) ?? '', /link/);
  assert.match(postEditError(p, { ...form, scheduledAt: '2020-01-01T10:00' }) ?? '', /passed/);
  assert.equal(postEditError(p, { ...form, scheduledAt: '2999-01-01T10:00' }), null);
});

test('editing an account sends only the fields its platform has', () => {
  const youtube = acc({ platform: 'youtube', pageId: 'b7c1-uuid' });
  assert.deepEqual(accountUpdatePayload(youtube, { ...accountForm(youtube), accountName: 'New' }), {
    accountName: 'New',
  });
  const linkedin = acc({ platform: 'linkedin' });
  assert.deepEqual(accountUpdatePayload(linkedin, { ...accountForm(linkedin), aiAutoReply: true }), {});
  const telegram = acc({ platform: 'telegram' });
  assert.deepEqual(accountUpdatePayload(telegram, { ...accountForm(telegram), aiAutoReply: true }), {
    aiAutoReply: true,
  });
  const ig = acc({});
  assert.deepEqual(accountUpdatePayload(ig, { ...accountForm(ig), pageId: '333333' }), {
    pageId: '333333',
    accountId: '111111',
  });
  const x = acc({ platform: 'x' });
  assert.deepEqual(accountUpdatePayload(x, { ...accountForm(x), apiKey: ' k ' }), { apiKey: 'k' });
});

test('posts go to connected accounts of the platform, oldest first', () => {
  const list = [
    acc({ id: 'new', status: 'connected', createdAt: '2026-02-01' }),
    acc({ id: 'old', status: 'connected', createdAt: '2026-01-01' }),
    acc({ id: 'off', status: 'disconnected', createdAt: '2025-01-01' }),
    acc({ id: 'fb', platform: 'facebook', status: 'connected', createdAt: '2025-01-01' }),
  ];
  assert.deepEqual(
    accountsFor(list, 'instagram').map(a => a.id),
    ['old', 'new'],
  );
});

test('a rule must do something before it is saved', () => {
  const check = (f: Partial<typeof EMPTY_RULE>) => ruleError(ruleInput({ ...EMPTY_RULE, name: 'A', ...f }));
  assert.match(ruleError(ruleInput(EMPTY_RULE)) ?? '', /name/);
  assert.match(check({}) ?? '', /keyword/);
  assert.match(check({ keywords: 'price' }) ?? '', /nothing/);
  assert.match(check({ keywords: 'price', autoDm: true }) ?? '', /DM/);
  assert.match(check({ keywords: 'price', useAi: true, delaySeconds: 11 }) ?? '', /delay/);
  // A DM after a comment is never sent by a rule for direct messages only.
  assert.match(check({ matchType: 'all', appliesTo: 'dms', autoDm: true, autoDmTemplate: 'Hi' }) ?? '', /nothing/);
  assert.equal(check({ keywords: 'price, , cost', replyTemplates: 'Hi\n\n' }), null);
  assert.deepEqual(ruleInput({ ...EMPTY_RULE, keywords: 'price, , cost' }).keywords, ['price', 'cost']);
  assert.equal(ruleInput(EMPTY_RULE).autoLike, false);
});

test('a comment never claims a private message was sent', () => {
  const ok = all({ status: 'success', replied: true, replyText: 'Hello', ruleId: 'r' });
  assert.equal(ok.tone, 'ok');
  assert.doesNotMatch(ok.text, /DM|private/i);
  const blocked = all({ status: 'success', replied: true, ruleId: 'r', error: 'DM not sent: Daily cap reached (5/5)' });
  assert.equal(blocked.tone, 'warn');
  assert.match(blocked.text, /not sent\. Daily cap reached/);
  for (const error of ['DM failed: (#10) no', 'Private reply failed: no', 'Dry run: private reply not sent']) {
    assert.match(all({ status: 'success', replied: true, error }).text, /DM\): not sent/);
  }
});

test('every comment status is told as it is', () => {
  const dry = all({ status: 'ignored', ruleId: 'r', replyText: 'Hello', error: 'Dry run: reply not sent' });
  assert.match(dry.text, /Test mode: nothing was sent.*Would have replied/);
  assert.match(all({ status: 'ignored', ruleId: 'r' }).text, /Test mode/); // a DM-only rule leaves no error text
  assert.match(all({ status: 'ignored' }).text, /No rule matched/);
  assert.match(all({ status: 'ignored', category: 'other' }).text, /nothing to answer/);
  assert.match(all({ status: 'ignored', error: 'Held for a person: complaint' }).text, /held for a person.*complaint/);
  assert.match(all({ status: 'ignored', error: 'Dismissed' }).text, /dismissed/);
  assert.match(all({ status: 'ignored', error: 'Dry run: would hide (spam)' }).text, /not hidden.*spam/);
  assert.match(all({ status: 'ignored', error: 'Not hidden: Shop is paused' }).text, /not hidden.*paused/);
  assert.match(all({ status: 'pending', replyText: 'Hello' }).text, /waiting for your OK.*not sent yet/);
  assert.match(all({ status: 'sending' }).text, /answering now/);
  assert.match(all({ status: 'escalated', error: 'Complaint: never answered automatically' }).text, /from a person/);
  assert.match(all({ status: 'moderated', error: 'Hidden: spam' }).text, /hidden.*Reason: spam/);
  assert.match(
    all({ status: 'failed', error: 'Not sent: Shop is paused', replyText: 'x' }).text,
    /was not sent.*paused/,
  );
  assert.match(all({ status: 'failed', error: 'Reply failed: a; DM failed: b' }).title, /reply failed/);
  assert.match(all({ status: 'failed', error: 'DM failed: b' }).title, /private message/);
  assert.match(all({ status: 'failed', error: 'Could not hide (spam): b' }).title, /hiding/);
  assert.match(all({ status: 'success', liked: true, replied: false }).text, /without a public reply.*Comment liked/);
});

test('post events', () => {
  assert.equal(postEvent(post({ status: 'unknown' })).tone, 'warn');
  assert.match(postEvent(post({ error: 'Dry run: not published.' })).title, /Test mode/);
  assert.equal(postEvent(post({ status: 'scheduled', error: 'Waiting: Shop is paused' })).tone, 'warn');
});

test('every text goes through the translation, and the server notes are still understood', () => {
  const mt = (text: string) => `[${text}]`;
  assert.equal(postOutcome(post({ status: 'published' }), mt).text, '[Post published on {{platform}}.]');
  const held = commentEvent(log({ status: 'ignored', error: 'Held for a person: complaint' }), [], mt);
  assert.equal(held.title, '[{{who}} commented. It was held for a person, so no reply was sent]');
  assert.deepEqual(held.lines, ['"price?"', '[Reason: {{reason}}]. [Answer it on {{platform}}.]']);
});
