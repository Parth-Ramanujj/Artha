import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { DataSource } from 'typeorm';
import { loadRemoteMediaBuffer } from '../../../common/media/load-remote-media';
import { SellerProduct, type ProductImage } from '../entities/seller-product.entity';
import { SellerMediaController } from './seller-media.controller';
import { SellerPhotosService } from './seller-photos.service';

jest.mock('../../../common/media/load-remote-media');
const download = jest.mocked(loadRemoteMediaBuffer);

const A = randomUUID();
const B = randomUUID();

describe('SellerPhotosService', () => {
  let ds: DataSource;
  let service: SellerPhotosService;
  let files: Map<string, Buffer>;
  let storage: Record<'isS3Available' | 'putFile' | 'getFile' | 'deleteFile', jest.Mock> & { isRemote: boolean };
  let writer: { skusOf: jest.Mock; remember: jest.Mock };
  let product: string;
  let jpeg: Buffer;

  const add = async (businessId: string) =>
    (await ds.getRepository(SellerProduct).insert({ businessId, name: 'Mug', images: [] })).identifiers[0].id as string;
  const imagesOf = async (id: string) => (await ds.getRepository(SellerProduct).findOneByOrFail({ id })).images;

  beforeAll(async () => {
    jpeg = await sharp({ create: { width: 600, height: 800, channels: 3, background: '#ffffff' } })
      .withExif({ IFD0: { Make: 'SecretPhone' } })
      .jpeg()
      .toBuffer();
  });
  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SellerProduct],
      synchronize: true,
    }).initialize();
    files = new Map();
    storage = {
      isRemote: false,
      isS3Available: jest.fn(() => false),
      putFile: jest.fn((key: string, data: Buffer) => Promise.resolve(void files.set(key, data))),
      getFile: jest.fn((key: string) =>
        files.has(key)
          ? Promise.resolve(files.get(key))
          : Promise.reject(Object.assign(new Error('x'), { code: 'ENOENT' })),
      ),
      deleteFile: jest.fn((key: string) => Promise.resolve(void files.delete(key))),
    };
    writer = { skusOf: jest.fn(() => Promise.resolve(new Map([[product, ['sku']]]))), remember: jest.fn() };
    service = new SellerPhotosService(ds.getRepository(SellerProduct), storage as never, writer as never);
    product = await add(A);
  });
  afterEach(() => ds.destroy());

  it('keeps a clean copy under a random name, which the public address opens', async () => {
    const [photo] = await service.upload(A, product, jpeg);
    expect(photo).toMatchObject({ width: 600, height: 800, format: 'jpeg', whitePct: 100, alt: null, url: null });
    expect(photo).not.toHaveProperty('key');
    const [[key, stored]] = [...files];
    expect(key).toMatch(new RegExp(`^seller-media/${A}/${A}_[0-9a-f]{32}\\.jpg$`));
    expect([stored.includes('SecretPhone'), photo.bytes]).toEqual([false, stored.length]);

    const set = jest.fn();
    const name = photo.src.replace('/api/seller-media/', '');
    await new SellerMediaController(service).photo(name, { set } as never);
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({ 'Content-Type': 'image/jpeg', 'X-Content-Type-Options': 'nosniff' }),
    );
  });

  it('opens nothing but photos: no path, no other folder, no guessed name', async () => {
    files.set(`seller-docs/${A}/1.bin`, jpeg);
    const random = 'a'.repeat(32);
    for (const name of [
      `${A}_${random}.jpg`,
      `../seller-docs/${A}/1.bin`,
      `${A}_../${random}.jpg`,
      `${A}_${random}.svg`,
      'x',
      '',
    ])
      expect(await service.file(name)).toBeNull();
    expect(storage.getFile).toHaveBeenCalledTimes(1);
    await expect(new SellerMediaController(service).photo('x', {} as never)).rejects.toThrow('Not found');
    storage.isRemote = true; // S3 is down: "not found" would be false, and marketplaces would drop the photo
    await expect(service.file(`${A}_${random}.jpg`)).rejects.toThrow('not reachable');
  });

  it('refuses what is not a photo, whatever it is called, and keeps nothing', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
    await expect(service.upload(A, product, svg)).rejects.toThrow('Upload a JPG, PNG or WebP photo');
    await expect(service.upload(A, product, jpeg.subarray(0, 100))).rejects.toThrow('could not be read');
    expect([files.size, await imagesOf(product)]).toEqual([0, []]);
  });

  it('keeps every photo when several arrive together, and stops at 20', async () => {
    const jobs = await Promise.allSettled(Array.from({ length: 22 }, () => service.upload(A, product, jpeg)));
    expect(jobs.filter(j => j.status === 'rejected').map(j => String(j.reason))).toEqual(
      Array(2).fill(expect.stringContaining('can have 20 photos')),
    );
    const images = await imagesOf(product);
    expect(images).toHaveLength(20);
    expect(new Set(images.map(i => i.key))).toEqual(new Set(files.keys())); // no file without a photo
  });

  it('does not touch the photos of another business', async () => {
    const [photo] = await service.upload(A, product, jpeg);
    for (const job of [
      service.upload(B, product, jpeg),
      service.addLink(B, product, 'https://x.in/1.jpg'),
      service.arrange(B, product, [], 'x'),
      service.remove(B, product, photo.id, 'x'),
    ])
      await expect(job).rejects.toThrow('Product not found');
    expect(files.size).toBe(1);
  });

  it('measures a photo behind a link and keeps only the link', async () => {
    download.mockResolvedValueOnce({ data: jpeg, mimetype: 'text/html' });
    const [photo] = await service.addLink(A, product, 'https://x.in/1.jpg');
    expect(photo).toMatchObject({ src: 'https://x.in/1.jpg', width: 600, whitePct: 100, bytes: jpeg.length });
    expect(files.size).toBe(0);
    download.mockResolvedValueOnce({ data: Buffer.from('<html>'), mimetype: 'image/jpeg' });
    await expect(service.addLink(A, product, 'https://x.in/2.jpg')).rejects.toThrow('could not be read');
    download.mockRejectedValueOnce(new Error('Blocked internal address: 10.0.0.1'));
    await expect(service.addLink(A, product, 'https://x.in/3.jpg')).rejects.toThrow('No photo could be opened');
    expect(await imagesOf(product)).toHaveLength(1);
    download.mockResolvedValueOnce({ data: jpeg, mimetype: 'image/jpeg' });
    expect((await service.addCopy(A, product, 'https://x.in/4.jpg'))[1]).toMatchObject({ url: null, format: 'jpeg' });
    expect(files.size).toBe(1);
  });

  it('saves an order and descriptions, but never loses a photo that the page did not know', async () => {
    const [first] = await service.upload(A, product, jpeg);
    const [, second] = await service.upload(A, product, jpeg);
    const sorted = await service.arrange(A, product, [{ id: second.id, alt: ' Front ' }, { id: first.id }], 'x');
    expect(sorted.map(i => [i.id, i.alt])).toEqual([
      [second.id, 'Front'],
      [first.id, null],
    ]);
    await expect(service.arrange(A, product, [{ id: second.id }], 'x')).rejects.toThrow('changed in the meantime');
    await expect(service.arrange(A, product, [{ id: second.id }, { id: randomUUID() }], 'x')).rejects.toThrow(
      'changed',
    );
    expect((await imagesOf(product)).map(i => i.id)).toEqual([second.id, first.id]);
  });

  it('deletes the file with the photo, and keeps both when the file cannot be deleted', async () => {
    const [photo] = await service.upload(A, product, jpeg);
    storage.isRemote = true;
    await expect(service.remove(A, product, photo.id, 'x')).rejects.toThrow('not reachable');
    expect([files.size, (await imagesOf(product)).length]).toEqual([1, 1]);
    storage.isRemote = false;
    expect(await service.remove(A, product, photo.id, 'x')).toEqual([]);
    expect(files.size).toBe(0);
  });

  it('keeps a version before each change of the photos, and none when nothing changes or a copy adds the first', async () => {
    download.mockResolvedValue({ data: jpeg, mimetype: 'image/jpeg' });
    await service.addCopy(A, product, 'https://x.in/0.jpg');
    expect(writer.remember).not.toHaveBeenCalled();
    const [first] = await service.upload(A, product, jpeg, 'Asha');
    const [, , last] = await service.addLink(A, product, 'https://x.in/1.jpg', 'Asha');
    const [, second] = await imagesOf(product);
    const order = [{ id: last.id }, { id: first.id }, { id: second.id }];
    await service.arrange(A, product, order, 'Asha');
    await service.arrange(A, product, order, 'Asha');
    await service.arrange(A, product, [{ ...order[0], alt: 'Front' }, order[1], order[2]], 'Asha');
    await service.remove(A, product, last.id, 'Asha');
    await expect(service.remove(A, product, last.id, 'Asha')).rejects.toThrow('Photo not found');
    const kept = (
      writer.remember.mock.calls as [string, { product: SellerProduct; skus: unknown }[], string, string][]
    ).map(([businessId, [now], reason, by]) => [businessId, now.product.images.length, now.skus, reason, by]);
    expect(kept).toEqual([1, 2, 3, 3, 3].map(photos => [A, photos, ['sku'], 'photos', 'Asha']));
  });

  it('goes back to the photos whose file is still there, and changes nothing while the storage is down', async () => {
    const [kept] = await service.upload(A, product, jpeg);
    await service.upload(A, product, jpeg);
    const was = await imagesOf(product);
    const link: ProductImage = { ...was[0], id: randomUUID(), key: null, url: 'https://x.in/1.jpg' };
    await service.remove(A, product, was[1].id, 'x');
    await ds.getRepository(SellerProduct).update(product, { images: [] }); // off the product, but the file is there
    const save = jest.fn(() => Promise.resolve());
    storage.isRemote = true;
    await expect(service.restore(A, product, was, save)).rejects.toThrow('not reachable');
    expect(save).not.toHaveBeenCalled();
    storage.isRemote = false;
    expect((await service.restore(A, product, [link, ...was], save)).map(i => i.id)).toEqual([link.id, kept.id]);
    await service.restore(A, product, [link, ...was], save);
    expect(save.mock.calls).toEqual([[true], [false]]);
  });

  it('takes no upload on a live server without permanent storage', async () => {
    const before = process.env.NODE_ENV;
    try {
      delete process.env.NODE_ENV; // the Docker image sets none
      await expect(service.upload(A, product, jpeg)).rejects.toThrow('no permanent file storage');
      storage.isS3Available.mockReturnValue(true);
      expect(await service.upload(A, product, jpeg)).toHaveLength(1);
    } finally {
      process.env.NODE_ENV = before;
    }
  });
});
