import { NotFoundException } from '@nestjs/common';
import { CatalogService } from './catalog.service';
import { EngineRegistry } from '../../engine/engine-registry.service';

describe('CatalogService', () => {
  const engine = {
    getCatalog: jest.fn().mockResolvedValue({ id: 'cat' }),
    getProducts: jest.fn().mockResolvedValue({ products: [], total: 0 }),
    getProduct: jest.fn().mockResolvedValue({ id: 'p1' }),
    sendProduct: jest.fn().mockResolvedValue({ id: 'm1' }),
    sendCatalog: jest.fn().mockResolvedValue({ id: 'm2' }),
  };
  const registry = {
    require: jest.fn((id: string, onMissing: () => Error) => {
      if (id !== 's1') throw onMissing();
      return engine;
    }),
  };
  const service = new CatalogService(registry as unknown as EngineRegistry);

  it('says the number is not connected instead of reaching a missing engine', async () => {
    await expect(service.getCatalog('nope')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.sendProduct('nope', 'c', 'p')).rejects.toThrow('Session nope not found or not connected');
    expect(engine.getCatalog).not.toHaveBeenCalled();
    expect(engine.sendProduct).not.toHaveBeenCalled();
  });

  it('passes each call to the session engine with its arguments, and pages from 1 by 20', async () => {
    await expect(service.getCatalog('s1')).resolves.toEqual({ id: 'cat' });
    await service.getProducts('s1');
    expect(engine.getProducts).toHaveBeenLastCalledWith({ page: 1, limit: 20 });
    await service.getProducts('s1', 3, 50);
    expect(engine.getProducts).toHaveBeenLastCalledWith({ page: 3, limit: 50 });
    await service.getProduct('s1', 'p1');
    expect(engine.getProduct).toHaveBeenCalledWith('p1');
    await service.sendProduct('s1', '91@c.us', 'p1', 'Look');
    expect(engine.sendProduct).toHaveBeenCalledWith('91@c.us', 'p1', 'Look');
    await service.sendCatalog('s1', '91@c.us');
    expect(engine.sendCatalog).toHaveBeenCalledWith('91@c.us', undefined);
  });
});
