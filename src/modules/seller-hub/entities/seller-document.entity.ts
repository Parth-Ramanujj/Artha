import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { DocumentType } from '../seller-platforms';

/** "We have this paper": its number and expiry date, and an encrypted copy if one was uploaded. */
@Entity('seller_documents')
export class SellerDocument {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index('IDX_seller_documents_business')
  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 40 })
  type: DocumentType;

  @Column({ type: 'varchar', length: 100, nullable: true })
  label: string | null;

  @Column({ type: 'varchar', length: 60, nullable: true })
  number: string | null;

  /** YYYY-MM-DD */
  @Index('IDX_seller_documents_expires')
  @Column({ type: 'varchar', length: 10, nullable: true })
  expiresOn: string | null;

  /** The last warning sent for this expiry date: 30, 7, 1 or 0 (expired). */
  @Column({ type: 'integer', nullable: true })
  notifiedStage: number | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  /** Where the encrypted copy is in the file storage; never sent to the browser. */
  @Column({ type: 'varchar', length: 200, nullable: true })
  fileKey: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  mimeType: string | null;

  @Column({ type: 'integer', nullable: true })
  sizeBytes: number | null;

  /** ISO time of the last upload. */
  @Column({ type: 'varchar', length: 24, nullable: true })
  uploadedAt: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  uploadedBy: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
