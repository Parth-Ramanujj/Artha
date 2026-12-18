import sharp from 'sharp';
import { loadRemoteMediaBuffer } from '../../../common/media/load-remote-media';

const SIZE = 96;

/**
 * A small copy of a profile picture as a data: URI. Instagram and Facebook picture links stop working after some
 * days, and a Telegram link contains the bot token, so the link itself is never kept. Undefined when it can't be read.
 */
export async function avatarData(url: string | undefined): Promise<string | undefined> {
  if (!url) return undefined;
  try {
    const { data } = await loadRemoteMediaBuffer(url);
    const small = await sharp(data)
      .resize(SIZE, SIZE, { fit: 'cover' })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 80 })
      .toBuffer();
    return `data:image/jpeg;base64,${small.toString('base64')}`;
  } catch {
    return undefined;
  }
}
