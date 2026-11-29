import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** The Meta (Facebook / Instagram / WhatsApp) ad account a business manages from the dashboard. One per business. */
@Entity('meta_ads_accounts')
@Index(['businessId'], { unique: true })
export class MetaAdsAccount {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  /** Always stored as act_<digits>. */
  @Column({ type: 'varchar', length: 40 })
  adAccountId: string;

  @Column({ type: 'varchar', length: 150 })
  accountName: string;

  @Column({ type: 'varchar', length: 10, default: 'INR' })
  currency: string;

  /** System-user access token, AES-256-GCM encrypted. Never selected by default, never returned by the API. */
  @Column({ type: 'text', select: false })
  accessToken: string;

  /** Facebook Page the ads run as (also the WhatsApp-connected Page for click-to-WhatsApp ads). */
  @Column({ type: 'varchar', length: 40, nullable: true })
  pageId: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  pageName: string | null;

  /** Optional Instagram account the ads show as on Instagram (otherwise Meta uses the Page). */
  @Column({ type: 'varchar', length: 40, nullable: true })
  instagramUserId: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
