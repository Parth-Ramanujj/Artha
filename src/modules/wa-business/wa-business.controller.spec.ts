import { ForbiddenException } from '@nestjs/common';
import { WaBusinessController } from './wa-business.controller';

describe('WaBusinessController keeps each business to its own WhatsApp numbers', () => {
  const sessions = [
    { id: 'a1', businessId: 'biz-a' },
    { id: 'a2', businessId: 'biz-a' },
    { id: 'b1', businessId: 'biz-b' },
    { id: 'd1', businessId: null }, // unassigned: belongs to the default business
  ];
  const make = () => {
    const service = {
      usage: jest.fn().mockResolvedValue({}),
      adLeads: jest.fn().mockResolvedValue([]),
      setCalling: jest.fn().mockResolvedValue({}),
      createInvoice: jest.fn().mockResolvedValue({}),
      getInvoice: jest.fn(),
      sendInvoice: jest.fn().mockResolvedValue({}),
      listInvoices: jest.fn().mockResolvedValue([]),
    };
    const businesses = { getOrCreateDefaultBusiness: jest.fn().mockResolvedValue({ id: 'biz-default' }) };
    const repo = { find: jest.fn().mockResolvedValue(sessions) };
    return { service, ctrl: new WaBusinessController(service as never, businesses as never, repo as never) };
  };
  const keyA = { businessId: 'biz-a', allowedSessions: null } as never;
  const keyA2Only = { businessId: 'biz-a', allowedSessions: ['a2'] } as never;

  it("refuses another business's number on every per-number route", async () => {
    const { ctrl, service } = make();
    await expect(ctrl.usage(keyA, { sessionId: 'b1' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(ctrl.setCalling(keyA, { sessionId: 'b1', enabled: true } as never)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(ctrl.createInvoice(keyA, { sessionId: 'd1' } as never)).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.usage).not.toHaveBeenCalled();
    expect(service.setCalling).not.toHaveBeenCalled();
    expect(service.createInvoice).not.toHaveBeenCalled();
    await ctrl.usage(keyA, { sessionId: 'a1' });
    expect(service.usage).toHaveBeenCalledWith('a1');
  });

  it('keeps a key limited to some numbers to those numbers', async () => {
    const { ctrl, service } = make();
    await expect(ctrl.usage(keyA2Only, { sessionId: 'a1' })).rejects.toBeInstanceOf(ForbiddenException);
    await ctrl.ads(keyA2Only, {});
    expect(service.adLeads).toHaveBeenCalledWith(['a2'], 30);
  });

  it("lists ads only from the business's own numbers, even when another number is asked for", async () => {
    const { ctrl, service } = make();
    await ctrl.ads(keyA, { sessionId: 'b1', days: 7 });
    expect(service.adLeads).toHaveBeenCalledWith([], 7);
    await ctrl.ads(keyA, {});
    expect(service.adLeads).toHaveBeenLastCalledWith(['a1', 'a2'], 30);
  });

  it('will not resend an invoice through a number the key cannot use', async () => {
    const { ctrl, service } = make();
    service.getInvoice.mockResolvedValue({ id: 'i1', sessionId: 'a1' });
    await expect(ctrl.sendInvoice(keyA2Only, 'i1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.getInvoice).toHaveBeenCalledWith('biz-a', 'i1');
    expect(service.sendInvoice).not.toHaveBeenCalled();
  });

  it('gives the super admin (no business) the default business and its unassigned numbers', async () => {
    const { ctrl, service } = make();
    await ctrl.ads({ businessId: null, allowedSessions: null } as never, {});
    expect(service.adLeads).toHaveBeenCalledWith(['d1'], 30);
    await ctrl.invoices({ businessId: null } as never);
    expect(service.listInvoices).toHaveBeenCalledWith('biz-default', null); // null: every number
  });
});
