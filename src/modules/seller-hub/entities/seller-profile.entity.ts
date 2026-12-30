import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { jsonColumnType } from '../../../common/utils/column-types';

export const BUSINESS_TYPES = ['proprietor', 'partnership', 'llp', 'company', 'huf', 'trust', 'other'] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

/** `apob`: an extra warehouse on the GST registration (additional place of business). */
export const ADDRESS_KINDS = ['registered', 'pickup', 'apob'] as const;
export type AddressKind = (typeof ADDRESS_KINDS)[number];

export interface SellerAddress {
  kind: AddressKind;
  line1: string;
  line2?: string | null;
  city: string;
  state: string;
  pincode: string;
}

/** The details every marketplace asks for: one row per business. */
@Entity('seller_profiles')
export class SellerProfile {
  @PrimaryColumn({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 150, nullable: true })
  legalName: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  businessType: BusinessType | null;

  @Column({ type: 'varchar', length: 15, nullable: true })
  gstin: string | null;

  /** For a small seller without a GSTIN. */
  @Column({ type: 'varchar', length: 30, nullable: true })
  enrolmentId: string | null;

  @Column({ type: 'varchar', length: 10, nullable: true })
  pan: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  brandName: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  trademarkNo: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  bankHolder: string | null;

  /** Never the full account number: these digits show which account was used and need no encryption. */
  @Column({ type: 'varchar', length: 4, nullable: true })
  bankLast4: string | null;

  @Column({ type: 'varchar', length: 11, nullable: true })
  bankIfsc: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  email: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  phone: string | null;

  @Column({ type: jsonColumnType() })
  addresses: SellerAddress[];

  @UpdateDateColumn()
  updatedAt: Date;
}
