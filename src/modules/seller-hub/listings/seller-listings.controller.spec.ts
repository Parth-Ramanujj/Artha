import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { applyGlobalValidation } from '../../../config/app-validation';
import { SellerAreaGuard } from '../team/seller-area.guard';
import { SellerListingsController } from './seller-listings.controller';
import { SellerListingsService } from './seller-listings.service';
import { SellerMappingsService } from './seller-mappings.service';

const SKU = '3f0c1f6e-0f0a-4b5e-9c55-0d8e8a1f2b3c';

describe('the listing routes', () => {
  let app: INestApplication<App>;
  const file = { buffer: Buffer.from('content'), name: 'meesho-listings-2026-12-30.csv', mimeType: 'text/csv' };
  const listings = {
    preview: jest.fn().mockResolvedValue({}),
    save: jest.fn().mockResolvedValue({}),
    file: jest.fn().mockResolvedValue(file),
    fill: jest.fn().mockResolvedValue(file),
  };
  const mappings = { save: jest.fn().mockResolvedValue({}) };

  beforeAll(async () => {
    const signIn = (context: ExecutionContext) => {
      context.switchToHttp().getRequest<{ seller: object }>().seller = { businessId: 'biz-a' };
      return true;
    };
    const module = await Test.createTestingModule({
      controllers: [SellerListingsController],
      providers: [
        { provide: SellerListingsService, useValue: listings },
        { provide: SellerMappingsService, useValue: mappings },
      ],
    })
      .overrideGuard(SellerAreaGuard)
      .useValue({ canActivate: signIn })
      .compile();
    app = module.createNestApplication();
    applyGlobalValidation(app);
    await app.init();
  });
  afterAll(() => app.close());
  const url = '/api/seller-hub/listings';

  it('does not take "mapping" for a marketplace', async () => {
    await request(app.getHttpServer()).put(`${url}/mapping/meesho`).send({ categories: {}, columns: [] }).expect(200);
    expect(mappings.save).toHaveBeenCalledWith('biz-a', 'meesho', { categories: {}, columns: [] });
    await request(app.getHttpServer()).put(`${url}/meesho/${SKU}`).send({ title: '  ', pricePaise: null }).expect(200);
    expect(listings.save).toHaveBeenCalledWith(
      'biz-a',
      'meesho',
      SKU,
      { title: null, pricePaise: null },
      expect.any(String),
    );
  });

  it('refuses a price that is not whole paise, an unknown field and an unknown state', async () => {
    const save = (body: object) => request(app.getHttpServer()).put(`${url}/meesho/${SKU}`).send(body);
    await save({ pricePaise: 10.5 }).expect(400);
    await save({ pricePaise: 0 }).expect(400);
    await save({ paused: true }).expect(400);
    await request(app.getHttpServer()).get(`${url}/preview?platformId=meesho&state=draft`).expect(400);
    await request(app.getHttpServer()).get(`${url}/preview?platformId=meesho&page=2`).expect(200);
    expect(listings.preview).toHaveBeenCalledWith('biz-a', { platformId: 'meesho', page: 2 }, expect.any(String));
  });

  it('sends a file to save, and takes one', async () => {
    const answer = await request(app.getHttpServer()).get(`${url}/meesho/file?format=csv&live=false`).expect(200);
    expect(answer.headers['content-disposition']).toBe('attachment; filename="meesho-listings-2026-12-30.csv"');
    expect(listings.file).toHaveBeenCalledWith('biz-a', 'meesho', 'csv', false, expect.stringMatching(/^http:/));
    await request(app.getHttpServer()).post(`${url}/meesho/fill?live=true`).attach('file', Buffer.from('x'), 'm.xlsx');
    expect(listings.fill).toHaveBeenCalledWith('biz-a', 'meesho', 'm.xlsx', Buffer.from('x'), true, expect.any(String));
    await request(app.getHttpServer()).post(`${url}/meesho/fill`).expect(400);
  });
});
