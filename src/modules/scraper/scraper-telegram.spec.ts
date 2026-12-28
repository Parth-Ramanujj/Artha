import { BadRequestException } from '@nestjs/common';
import { readTelegramPage, ScraperTelegramService, telegramName } from './scraper-telegram.service';

/** The parts of Telegram's page that are read, as it was on 2026-12-28. */
const CHANNEL = `
<div class="tgme_channel_info">
  <i class="tgme_page_photo_image"><img src="https://cdn/p.jpg"></i>
  <div class="tgme_channel_info_header_title"><span dir="auto">Padosi &amp; Co</span></div>
  <div class="tgme_channel_info_header_username"><a>@padosi</a></div>
  <div class="tgme_channel_info_counters">
    <div class="tgme_channel_info_counter"><span class="counter_value">29.8K</span> <span class="counter_type">subscribers</span></div>
    <div class="tgme_channel_info_counter"><span class="counter_value">16</span> <span class="counter_type">photos</span></div>
  </div>
  <div class="tgme_channel_info_description">First line<br/>Second line</div>
</div>
<a class="tme_messages_more" data-before="7"></a>
<div class="tgme_widget_message" data-post="padosi/7">
  <a class="tgme_widget_message_reply"><div class="tgme_widget_message_text js-message_reply_text">quoted</div></a>
  <a class="tgme_widget_message_photo_wrap" style="width:8px;background-image:url('https://cdn/a.jpg')"></a>
  <div class="tgme_widget_message_text js-message_text"><b>Hello</b><br><br>કેમ છો</div>
  <span class="tgme_widget_message_views">1.2K</span>
  <a class="tgme_widget_message_date"><time datetime="2026-12-20T10:00:00+00:00">10:00</time></a>
</div>
<div class="tgme_widget_message" data-post="padosi/9">
  <i class="tgme_widget_message_video_thumb" style="background-image:url('https://cdn/v.jpg')"></i><video src="https://cdn/v.mp4"></video>
</div>`;
const page = (title: string, extra: string) => `<div class="tgme_page">
  <img class="tgme_page_photo_image" src="https://cdn/g.jpg">
  ${title && `<div class="tgme_page_title"><span dir="auto">${title}</span></div>`}
  ${extra}<div class="tgme_page_description">About</div></div>`;

describe('telegramName', () => {
  it.each([
    ['@telegram', 'telegram'],
    [' durov ', 'durov'],
    ['https://t.me/telegram', 'telegram'],
    ['t.me/s/telegram?before=20', 'telegram'],
    ['https://t.me/telegram/441', 'telegram'],
    ['https://telegram.me/telegram', 'telegram'],
    ['https://padosi.t.me', 'padosi'],
  ])('reads %s', (text, name) => expect(telegramName(text)).toBe(name));

  it.each(['https://t.me/+AbCdEf123', 't.me/joinchat/AAAA', 'https://t.me/c/123456/7'])('says %s is private', text =>
    expect(() => telegramName(text)).toThrow(/private/),
  );

  it.each(['', '@', 'insurance agents', 'https://t.me/', 'https://example.com/telegram', '../etc', 'a/../b', '123456'])(
    'refuses %j',
    text => expect(() => telegramName(text)).toThrow(BadRequestException),
  );
});

describe('readTelegramPage', () => {
  it('reads a channel and its posts, newest first, without the quoted post', () => {
    expect(readTelegramPage(CHANNEL, 'padosi')).toEqual({
      chat: {
        name: 'padosi',
        link: 'https://t.me/padosi',
        title: 'Padosi & Co',
        description: 'First line\nSecond line',
        picture: 'https://cdn/p.jpg',
        counts: ['29.8K subscribers', '16 photos'],
        can_join: true,
      },
      posts: [
        {
          id: '9',
          link: 'https://t.me/padosi/9',
          text: null,
          published_at: null,
          views: null,
          image: 'https://cdn/v.jpg',
          video: 'https://cdn/v.mp4',
        },
        {
          id: '7',
          link: 'https://t.me/padosi/7',
          text: 'Hello\n\nકેમ છો',
          published_at: '2026-12-20T10:00:00+00:00',
          views: '1.2K',
          image: 'https://cdn/a.jpg',
          video: null,
        },
      ],
      next_before: '7',
    });
  });

  it('reads a group, which has no posts on the web, and tells a bot from it', () => {
    const extra = (text: string) => `<div class="tgme_page_extra">${text}</div>`;
    expect(readTelegramPage(page('Chat', extra('9 742 members, 1 460 online')), 'chat')).toMatchObject({
      chat: { title: 'Chat', counts: ['9 742 members, 1 460 online'], can_join: true, picture: 'https://cdn/g.jpg' },
      posts: null,
    });
    const bot = readTelegramPage(page('BotFather', extra('@BotFather') + extra('7 813 monthly users')), 'BotFather');
    expect(bot.chat).toMatchObject({ counts: ['7 813 monthly users'], can_join: false });
  });
});

describe('ScraperTelegramService', () => {
  const service = new ScraperTelegramService();
  const answer = (status: number, body: string) =>
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response(body, { status }));
  afterEach(() => jest.restoreAllMocks());

  it('asks for the words and the page', async () => {
    const spy = answer(200, CHANNEL);
    await expect(service.get('@padosi', ' health plan ', '7')).resolves.toMatchObject({ next_before: '7' });
    expect(String((spy.mock.calls[0] as unknown[])[0])).toBe('https://t.me/s/padosi?q=health+plan&before=7');
  });

  it('says when there is no such name, a refusal, or no answer', async () => {
    answer(200, page('', ''));
    await expect(service.get('nobody_here')).rejects.toMatchObject({ status: 404 });
    answer(429, '');
    await expect(service.get('padosi')).rejects.toMatchObject({ status: 502 });
    jest.spyOn(global, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    await expect(service.get('padosi')).rejects.toMatchObject({ status: 503 });
  });
});
