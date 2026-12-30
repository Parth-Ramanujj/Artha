import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { dateColumnType, jsonColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

export interface SimSlot {
  slot: number;
  label: string;
}

/** An Android phone paired with a business; it makes the calls and sends the SMS with its own SIM. */
@Entity('sim_phones')
export class SimPhone {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 60 })
  name: string;

  @Column({ type: 'varchar', length: 80, nullable: true })
  model: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  androidVersion: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  appVersion: string | null;

  /** The SIMs the phone's owner shares with Artha. */
  @Column({ type: jsonColumnType() })
  sims: SimSlot[];

  /** Hash of the token the phone logs in with; the token itself is shown once, to the phone. */
  @Index('UQ_sim_phones_token', { unique: true })
  @Column({ type: 'varchar', length: 64, select: false })
  tokenHash: string;

  /** The API key the phone was paired with: when it stops being valid, the phone is logged out. Null: open mode. */
  @Column({ type: 'varchar', length: 36, nullable: true })
  apiKeyId: string | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  lastSeenAt: Date | null;

  /** End of the 30 days already paid for. Null: paired before fees existed, gets one free period. */
  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  paidUntil: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}
