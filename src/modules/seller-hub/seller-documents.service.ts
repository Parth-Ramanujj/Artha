import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { createLogger } from '../../common/services/logger.service';
import { StorageService } from '../../common/storage/storage.service';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '../audit/entities/audit-log.entity';
import { canEncrypt, decryptBytes, encryptBytes } from '../integrations/google/google-token-crypto';
import { SaveSellerDocumentDto } from './dto/seller-document.dto';
import { SellerDocument } from './entities/seller-document.entity';
import { logSellerChange } from './seller-change-log';
import type { DocumentType } from './seller-platforms';
import { isFssai, looksLikeAadhaar } from './seller-validators';

const MAX_DOCUMENTS = 50;
/** The papers an Aadhaar card could be given as. */
const MAYBE_AADHAAR: readonly DocumentType[] = ['id_proof', 'address_proof', 'other'];

/** By the first bytes, not the name. */
const FILE_TYPES = [
  { mimeType: 'application/pdf', ext: 'pdf', is: (head: string) => head.startsWith('%PDF-') },
  { mimeType: 'image/jpeg', ext: 'jpg', is: (head: string) => head.startsWith('\xff\xd8\xff') },
  { mimeType: 'image/png', ext: 'png', is: (head: string) => head.startsWith('\x89PNG\r\n\x1a\n') },
  { mimeType: 'image/webp', ext: 'webp', is: (head: string) => /^RIFF[^]{4}WEBP/.test(head) },
];
const CHANGED = 'This paper was changed in the meantime. Reload the page and try again.';

export type SellerDocumentView = Omit<SellerDocument, 'fileKey'> & { hasFile: boolean };

@Injectable()
export class SellerDocumentsService {
  private readonly logger = createLogger('SellerDocumentsService');

  constructor(
    @InjectRepository(SellerDocument, 'data') private readonly documents: Repository<SellerDocument>,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  async list(
    businessId: string,
  ): Promise<{ items: SellerDocumentView[]; canUpload: boolean; uploadBlockedReason: string | null }> {
    const rows = await this.documents.find({ where: { businessId }, order: { type: 'ASC', createdAt: 'ASC' } });
    const uploadBlockedReason = this.uploadBlockedReason();
    return { items: rows.map(row => this.view(row)), canUpload: !uploadBlockedReason, uploadBlockedReason };
  }

  async create(businessId: string, dto: SaveSellerDocumentDto): Promise<SellerDocumentView> {
    const row = this.documents.create({
      businessId,
      label: null,
      number: null,
      expiresOn: null,
      notifiedStage: null,
      notes: null,
      fileKey: null,
      mimeType: null,
      sizeBytes: null,
      uploadedAt: null,
      uploadedBy: null,
      ...this.changes(dto),
    });
    this.check(row);
    if ((await this.documents.countBy({ businessId })) >= MAX_DOCUMENTS)
      throw new BadRequestException('You can keep 50 documents. Delete one first.');
    const saved = await this.documents.save(row);
    logSellerChange(this.audit, { record: 'paper', businessId, id: saved.id, type: saved.type }, null, saved);
    return this.view(saved);
  }

  async update(businessId: string, id: string, dto: SaveSellerDocumentDto): Promise<SellerDocumentView> {
    const row = await this.findOwn(businessId, id);
    const changes = this.changes(dto);
    if (changes.expiresOn !== undefined && changes.expiresOn !== row.expiresOn) changes.notifiedStage = null;
    this.check({ ...row, ...changes });
    // Only what was sent, not save(row): that would undo a warning recorded meanwhile, or bring back a deleted paper.
    await this.documents.update({ id, businessId }, changes);
    const saved = await this.findOwn(businessId, id);
    logSellerChange(this.audit, { record: 'paper', businessId, id, type: row.type }, row, { ...row, ...changes });
    return this.view(saved);
  }

  async remove(businessId: string, id: string): Promise<void> {
    const row = await this.findOwn(businessId, id);
    if (row.fileKey) {
      this.assertStorageReachable();
      await this.storage.deleteFile(row.fileKey);
    }
    const { affected } = await this.documents.delete({ id, businessId, fileKey: row.fileKey ?? IsNull() });
    if (!affected) throw new ConflictException(CHANGED);
    logSellerChange(this.audit, { record: 'paper', businessId, id, type: row.type }, row, null);
  }

  /** Keeps an encrypted copy of the paper, in place of the one it had. */
  async attach(businessId: string, id: string, data: Buffer, uploadedBy: string): Promise<SellerDocumentView> {
    const row = await this.findOwn(businessId, id);
    const blocked = this.uploadBlockedReason();
    if (blocked) throw new ServiceUnavailableException(blocked);
    const mimeType = FILE_TYPES.find(t => t.is(data.toString('latin1', 0, 12)))?.mimeType;
    if (!mimeType) throw new BadRequestException('Upload a PDF, JPG, PNG or WebP file.');

    const fileKey = `seller-docs/${businessId}/${randomUUID()}.bin`;
    await this.storage.putFile(fileKey, encryptBytes(data));
    const copy = {
      fileKey,
      mimeType,
      sizeBytes: data.length,
      uploadedAt: new Date().toISOString(),
      uploadedBy: uploadedBy.slice(0, 100),
    };
    try {
      // Not save(row): that would bring back a paper deleted while the file was being stored, or an old expiry date.
      const { affected } = await this.documents.update({ id, businessId, fileKey: row.fileKey ?? IsNull() }, copy);
      if (!affected) throw new ConflictException(CHANGED);
    } catch (err) {
      await this.storage.deleteFile(fileKey).catch(e => this.warnNotDeleted('new', e));
      throw err;
    }
    logSellerChange(this.audit, { record: 'paper', businessId, id, type: row.type }, row, { ...row, ...copy });
    if (row.fileKey) {
      try {
        this.assertStorageReachable();
        await this.storage.deleteFile(row.fileKey);
      } catch (err) {
        this.warnNotDeleted('old', err); // it goes when the business is deleted
      }
    }
    return this.view(await this.findOwn(businessId, id));
  }

  async file(businessId: string, id: string): Promise<{ buffer: Buffer; mimeType: string; name: string }> {
    const { fileKey, mimeType, type } = await this.findOwn(businessId, id);
    const fileType = FILE_TYPES.find(t => t.mimeType === mimeType);
    if (!fileKey || !fileType) throw new NotFoundException('This paper has no copy yet.');
    this.assertStorageReachable();
    const stored = await this.storage.getFile(fileKey).catch((err: { code?: string; name?: string }) => {
      if (err.code === 'ENOENT' || err.name === 'NoSuchKey')
        throw new NotFoundException('The file is no longer on the server. Upload it again.');
      throw err;
    });
    const buffer = decryptBytes(stored);
    void this.audit.logInfo(AuditAction.SELLER_DOCUMENT_VIEWED, { metadata: { documentId: id, type } });
    return { buffer, mimeType: fileType.mimeType, name: `${type}.${fileType.ext}` };
  }

  private view({ fileKey, ...row }: SellerDocument): SellerDocumentView {
    return { ...row, hasFile: !!fileKey };
  }

  private uploadBlockedReason(): string | null {
    if (!canEncrypt()) return 'This server cannot encrypt files yet. Set GOOGLE_TOKEN_ENCRYPTION_KEY.';
    // Not storage.isRemote: it stays true while files go to the local folder, which a restart of the live server wipes.
    // A server that does not set NODE_ENV counts as live: the Docker image sets none.
    if (!this.storage.isS3Available() && !['development', 'test'].includes(process.env.NODE_ENV ?? ''))
      return 'This server has no permanent file storage yet. You can still record the paper and its expiry date.';
    return null;
  }

  /** While S3 is down the storage looks only in the local folder, and reports a delete there as done. */
  private assertStorageReachable(): void {
    if (this.storage.isRemote && !this.storage.isS3Available())
      throw new ServiceUnavailableException('File storage is not reachable. Try again in a few minutes.');
  }

  private warnNotDeleted(which: 'new' | 'old', err: unknown): void {
    this.logger.warn(`Could not delete the ${which} copy of a paper`, { error: String(err) });
  }

  private async findOwn(businessId: string, id: string): Promise<SellerDocument> {
    const row = await this.documents.findOneBy({ id, businessId });
    if (!row) throw new NotFoundException('Document not found');
    return row;
  }

  /** What was sent: undefined leaves a field as it is, null or an empty text clears it. */
  private changes(dto: SaveSellerDocumentDto): Partial<SellerDocument> {
    const changes: Partial<SellerDocument> = { type: dto.type };
    for (const field of ['label', 'number', 'notes'] as const) {
      if (dto[field] !== undefined) changes[field] = dto[field]?.trim() || null;
    }
    if (dto.expiresOn !== undefined) changes.expiresOn = dto.expiresOn;
    return changes;
  }

  private check({ type, number }: Pick<SellerDocument, 'type' | 'number'>): void {
    if (!number) return;
    if (type === 'fssai' && !isFssai(number))
      throw new BadRequestException('This FSSAI number is not valid. It has 14 digits and starts with 1 or 2.');
    if (MAYBE_AADHAAR.includes(type) && looksLikeAadhaar(number))
      throw new BadRequestException(
        'Do not save an Aadhaar number here. Use another ID, such as a passport or driving licence.',
      );
  }
}
