import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BusinessController } from './business.controller';
import { DeleteBusinessDto } from './dto/delete-business.dto';

// FUNC-02: deleting erases a customer's data, so the screen's DELETE needs the business's name typed.
describe('DELETE /businesses/:id', () => {
  const owner = { businessId: null } as never;
  const setup = () => {
    const service = {
      assertBusinessAccess: jest.fn(),
      findOne: jest.fn(() => Promise.resolve({ id: 'b1', name: 'Acme Store' })),
      remove: jest.fn(() => Promise.resolve()),
    };
    return { service, controller: new BusinessController(service as never) };
  };

  it('deletes when the typed name matches', async () => {
    const { service, controller } = setup();
    await controller.remove('b1', { confirmName: ' Acme Store ' }, owner);
    expect(service.remove).toHaveBeenCalledWith('b1');
  });

  it('refuses another name and deletes nothing', async () => {
    const { service, controller } = setup();
    await expect(controller.remove('b1', { confirmName: 'acme store' }, owner)).rejects.toThrow(BadRequestException);
    expect(service.remove).not.toHaveBeenCalled();
  });

  it('requires the name in the body', async () => {
    expect(await validate(plainToInstance(DeleteBusinessDto, {}))).not.toHaveLength(0);
  });
});
