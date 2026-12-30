import { AuditService } from '../audit/audit.service';
import { AuditAction } from '../audit/entities/audit-log.entity';
import type { SaveSellerDocumentDto } from './dto/seller-document.dto';
import type { SaveChannelDto, SavePlatformDto } from './dto/seller-hub.dto';
import type { SaveSellerProfileDto } from './dto/seller-profile.dto';
import type { SellerConnection } from './entities/seller-connection.entity';
import type { SellerDocument } from './entities/seller-document.entity';
import type { SellerMapping } from './entities/seller-listing.entity';
import type { SellerSettings } from './entities/seller-settings.entity';

type Field =
  | keyof SaveChannelDto
  | keyof SavePlatformDto
  | keyof SaveSellerProfileDto
  | keyof SaveSellerDocumentDto
  | keyof Pick<SellerDocument, 'fileKey' | 'mimeType' | 'sizeBytes'>
  | keyof Omit<SellerSettings, 'businessId' | 'updatedAt' | 'telegramStarted'>
  | keyof Pick<SellerConnection, 'adapter' | 'config' | 'secrets' | 'buffer'>
  | keyof Pick<SellerMapping, 'categories' | 'columns'>
  | 'role';

/**
 * Every field whose change is logged, and how much of its value goes in the log. The log outlives the business (it is
 * kept for AUDIT_RETENTION_DAYS), so a number shows its last 4 characters, and a name, contact or note nothing.
 */
const SHOW: Record<Field, 'all' | 'last4' | 'none'> = {
  // an application
  status: 'all',
  appliedOn: 'all',
  sellerId: 'last4',
  contact: 'none',
  notes: 'none',
  doneSteps: 'all',
  // the business details
  legalName: 'none',
  businessType: 'all',
  gstin: 'last4',
  enrolmentId: 'last4',
  pan: 'last4',
  brandName: 'none',
  trademarkNo: 'last4',
  bankHolder: 'none',
  bankLast4: 'all', // no more of the account number is ever saved
  bankIfsc: 'all', // the branch, not the account
  email: 'none',
  phone: 'last4',
  addresses: 'none',
  // a paper and its copy
  type: 'all',
  label: 'none',
  number: 'last4',
  expiresOn: 'all',
  fileKey: 'none',
  mimeType: 'all',
  sizeBytes: 'all',
  // a marketplace: one list for every business, nothing personal
  name: 'all',
  category: 'all',
  needsApproval: 'all',
  modes: 'all',
  capabilities: 'all',
  apiNote: 'all',
  requirements: 'all',
  feeNotes: 'all',
  feeRules: 'all',
  gstOnFeesPct: 'all',
  listingRules: 'all',
  imageRules: 'all',
  dispatchSlaHours: 'all',
  signupUrl: 'all',
  panelUrl: 'all',
  feeSourceUrl: 'all',
  docsSourceUrl: 'all',
  lastVerifiedAt: 'all',
  isActive: 'all',
  // the settings, a connection, a mapping, a role
  pricing: 'all',
  telegramToken: 'none',
  telegramChatId: 'last4',
  webhookUrl: 'none', // often holds a secret of its own
  webhookSecret: 'none',
  alertEmail: 'none',
  adapter: 'all',
  config: 'none',
  secrets: 'none',
  buffer: 'all',
  categories: 'all',
  columns: 'all',
  role: 'all',
};

/** An empty list is the same as nothing. */
const valueOf = (value: unknown) => (Array.isArray(value) && !value.length ? null : (value ?? null));

function shown(field: Field, value: unknown): unknown {
  if (value === null || SHOW[field] === 'all') return value;
  // The last 4 of a short number would be most of it.
  return SHOW[field] === 'last4' && (value as string).length >= 8 ? `••••${(value as string).slice(-4)}` : '••••';
}

/** Logs who changed what: the old and the new value of each changed field. `null`: it did not exist before, or is gone. */
export function logSellerChange(
  audit: AuditService,
  about: {
    record: 'application' | 'details' | 'paper' | 'marketplace' | 'settings' | 'connection' | 'mapping' | 'role';
    businessId?: string;
    id?: string;
    type?: string;
  },
  before: Partial<Record<Field, unknown>> | null,
  after: Partial<Record<Field, unknown>> | null,
): void {
  // Without nulls inside: a second address line sent as null is the same as one left out.
  const text = (value: unknown) => JSON.stringify(valueOf(value), (_key, part: unknown) => part ?? undefined);
  const changed = (Object.keys(SHOW) as Field[]).filter(f => text(before?.[f]) !== text(after?.[f]));
  if (!changed.length) return;
  // The seller panel of one business can hold its seller number; the one of a marketplace is the same for everybody.
  const own = (f: Field, value: unknown) => about.record === 'application' && f === 'panelUrl' && value !== null;
  const values = (row: typeof before) =>
    row && Object.fromEntries(changed.map(f => [f, own(f, valueOf(row[f])) ? '••••' : shown(f, valueOf(row[f]))]));
  const { businessId, ...record } = about;
  void audit.logInfo(AuditAction.SELLER_DATA_CHANGED, {
    businessId,
    metadata: { ...record, before: values(before), after: values(after) },
  });
}
