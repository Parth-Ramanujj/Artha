import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateBatchDto } from './dto/ai-calling.dto';

const errors = async (consentConfirmed?: unknown) =>
  (await validate(plainToInstance(CreateBatchDto, { name: 'List', contacts: [{ phone: '1' }], consentConfirmed }))).map(
    e => e.property,
  );

it('does not start a call list until someone confirms these people may be called', async () => {
  expect(await errors()).toEqual(['consentConfirmed']);
  expect(await errors(false)).toEqual(['consentConfirmed']);
  expect(await errors(true)).toEqual([]);
});
