import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { SellerRole } from '../team/seller-roles';

/** What a login or an API key of the business may do in the Seller Hub. No row means owner. */
@Entity('seller_members')
@Index('UQ_seller_members_business_member', ['businessId', 'memberId'], { unique: true })
export class SellerMember {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  /** UserAccount.id for someone who logs in, ApiKey.id for a key. */
  @Column({ type: 'varchar', length: 36 })
  memberId: string;

  @Column({ type: 'varchar', length: 12 })
  role: SellerRole;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
