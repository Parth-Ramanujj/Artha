import 'reflect-metadata';
import { UNSCOPED_KEY } from '../auth/decorators/auth.decorators';
import { SyncController } from '../integrations/sync.controller';
import { WorkflowController } from '../workflow/workflow.controller';
import { ContactSegmentController } from './contact-segment.controller';
import { ContactController, ExportController } from './conversation.controller';

// Contacts and leads belong to the whole business, so a key limited to some numbers must not reach them.
// ApiKeyGuard answers 403 on routes with this marker (api-key.guard.spec.ts).
describe('customer list routes refuse a key limited to some numbers', () => {
  const marked = (controller: object): boolean => Reflect.getMetadata(UNSCOPED_KEY, controller) === true;
  const routeMarked = (controller: { prototype: object }, name: string): boolean =>
    marked(Object.getOwnPropertyDescriptor(controller.prototype, name)?.value as object);

  it('contacts and segments, on the whole controller', () => {
    expect(marked(ContactController)).toBe(true);
    expect(marked(ContactSegmentController)).toBe(true);
  });

  it('the data sync, which exports and sends all contacts or chats of the business', () => {
    expect(marked(SyncController)).toBe(true);
  });

  it('the contact export, while the conversation export stays open (it is limited to the numbers of the key)', () => {
    expect(routeMarked(ExportController, 'exportContacts')).toBe(true);
    expect(routeMarked(ExportController, 'exportConversations')).toBe(false);
  });

  it.each(['listLeads', 'leadStats', 'updateLeadStatus', 'updateLeadClassification', 'deleteLead'])(
    'lead route %s',
    name => expect(routeMarked(WorkflowController, name)).toBe(true),
  );
});
