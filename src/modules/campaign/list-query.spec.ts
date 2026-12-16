import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ListQueryDto } from './dto/campaign.dto';

const read = (q: object) => {
  const dto = plainToInstance(ListQueryDto, q, { enableImplicitConversion: true });
  return validateSync(dto).length ? 'refused' : dto;
};

describe('campaign list paging', () => {
  it('reads numbers from the query string', () => {
    expect(read({ limit: '50', offset: '0', status: 'draft' })).toEqual({ limit: 50, offset: 0, status: 'draft' });
    expect(read({})).toEqual({});
  });

  it.each([{ limit: 'abc' }, { limit: '-1' }, { limit: '0' }, { limit: '5000' }, { offset: '-5' }, { offset: '' }])(
    'refuses %j',
    q => expect(read(q)).toBe('refused'),
  );
});
