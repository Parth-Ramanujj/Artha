import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UsernameLookupDto } from './username-lookup.dto';

const errors = (payload: object) =>
  validate(plainToInstance(UsernameLookupDto, payload), { whitelist: true, forbidNonWhitelisted: true });

describe('UsernameLookupDto', () => {
  it.each(['blue', 'john.doe_99', '_x', 'a-b'])('accepts %s', async username => {
    expect(await errors({ username })).toHaveLength(0);
  });

  it.each(['', '-rf', '--all', 'a b', 'a/b', 'x{?}', 'a'.repeat(65)])('rejects %j', async username => {
    expect(await errors({ username })).not.toHaveLength(0);
  });

  it('accepts the three scopes and rejects others', async () => {
    for (const scope of ['priority', 'all', 'secondary'])
      expect(await errors({ username: 'blue', scope })).toHaveLength(0);
    expect(await errors({ username: 'blue', scope: 'everything' })).not.toHaveLength(0);
  });
});
