import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as cheerio from 'cheerio';
import { createLogger } from '../../common/services/logger.service';

const TIMEOUT_MS = 20_000;

/** The public name in "@name", "name" or a Telegram link. */
export function telegramName(text: string): string {
  const typed = text.trim();
  const link = /^(?:https?:\/\/)?(?:([\w-]+)\.)?(?:t|telegram)\.me(?:\/([^?#]*))?/i.exec(typed);
  const parts = (link?.[2] ?? '').split('/').filter(Boolean);
  if (/^(\+|joinchat$|c$)/i.test(parts[0] ?? ''))
    throw new BadRequestException('That link is of a private channel or group: only its members can see it.');
  const own = link?.[1] && link[1].toLowerCase() !== 'www' ? link[1] : undefined;
  const name = link ? (own ?? (parts[0] === 's' ? parts[1] : parts[0]) ?? '') : typed.replace(/^@/, '');
  if (!/^[a-z]\w{3,31}$/i.test(name))
    throw new BadRequestException('Type the @name of a channel or group, or paste its t.me link.');
  return name;
}

/** A line break is only a tag on the page, and text() would join the lines around it. */
function textOf($: cheerio.CheerioAPI, part: ReturnType<cheerio.CheerioAPI>): string | null {
  part.find('br').replaceWith('\n');
  return part.text().trim() || null;
}
const background = (style?: string) => /background-image:\s*url\(['"]?(https:[^'")]+)/.exec(style ?? '')?.[1] ?? null;

/** What Telegram's page of a channel (`posts`), or of a group, person or bot (no posts there) says. */
export function readTelegramPage(html: string, name: string) {
  const $ = cheerio.load(html);
  const channel = $('.tgme_channel_info').first();
  const isChannel = channel.length > 0;
  const page = isChannel ? channel : $('.tgme_page').first();
  const counts = isChannel
    ? page
        .find('.tgme_channel_info_counter')
        .map((_, c) => `${$(c).find('.counter_value').text()} ${$(c).find('.counter_type').text()}`)
        .get()
    : page
        .find('.tgme_page_extra')
        .map((_, e) => $(e).text().trim())
        .get();
  const chat = {
    name,
    link: `https://t.me/${name}`,
    title: page
      .find(isChannel ? '.tgme_channel_info_header_title' : '.tgme_page_title')
      .find('span[dir]')
      .first()
      .text()
      .trim(),
    description: textOf($, page.find(isChannel ? '.tgme_channel_info_description' : '.tgme_page_description').first()),
    picture:
      page
        .find(isChannel ? '.tgme_page_photo_image img' : 'img.tgme_page_photo_image')
        .first()
        .attr('src') ?? null,
    counts: counts.filter(c => !c.startsWith('@')),
    /** What pressing the link does: a channel or group can be joined, a person or bot only written to. */
    can_join: isChannel || counts.some(c => /subscriber|member/i.test(c)),
  };
  if (!isChannel) return { chat, posts: null, next_before: null };

  const posts = $('.tgme_widget_message[data-post]')
    .map((_, el) => {
      const post = $(el);
      const id = post.attr('data-post')?.split('/').pop() ?? '';
      const video = post.find('video').first();
      const photo = post.find('.tgme_widget_message_photo_wrap, .tgme_widget_message_video_thumb').first();
      return {
        id,
        link: `https://t.me/${name}/${id}`,
        // The post it answers is quoted inside it, with a text of its own.
        text: textOf($, post.find('.js-message_text').first()),
        published_at: post.find('.tgme_widget_message_date time').attr('datetime') ?? null,
        views: post.find('.tgme_widget_message_views').first().text().trim() || null,
        image: background(photo.attr('style')),
        video: video.attr('src') ?? null,
      };
    })
    .get()
    .reverse();
  return { chat, posts, next_before: $('.tme_messages_more[data-before]').attr('data-before') ?? null };
}

/**
 * A public Telegram channel or group as Telegram's own web page shows it to everyone, one page for each question.
 * Telegram's terms allow ordinary viewing only, and forbid collecting its content or giving it to an AI: so nothing
 * is stored here, and nothing else in Artha may be fed from it.
 */
@Injectable()
export class ScraperTelegramService {
  private readonly logger = createLogger('ScraperTelegramService');

  /** The chat and its newest posts, or those with `words`, older than the post `before`. */
  async get(text: string, words?: string, before?: string) {
    const name = telegramName(text);
    const url = new URL(`https://t.me/s/${name}`);
    if (words?.trim()) url.searchParams.set('q', words.trim());
    if (before) url.searchParams.set('before', before);

    let res: Response;
    let html: string;
    try {
      res = await fetch(url, {
        headers: { 'Accept-Language': 'en' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      html = await res.text();
    } catch (err) {
      this.logger.warn(`Telegram did not answer: ${err instanceof Error ? err.message : String(err)}`);
      throw new ServiceUnavailableException('Telegram did not answer. Try again in a minute.');
    }
    if (!res.ok) {
      this.logger.warn(`Telegram answered ${res.status} for a public page`);
      throw new BadGatewayException('Telegram is refusing requests from this server for now. Try again later.');
    }
    const read = readTelegramPage(html, name);
    if (!read.chat.title) throw new NotFoundException('Nothing public on Telegram has that name. Check the spelling.');
    return read;
  }
}
