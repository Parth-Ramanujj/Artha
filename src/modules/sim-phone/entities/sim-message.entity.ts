import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export type SimMessageStatus = 'requested' | 'sent' | 'delivered' | 'failed';

/** An SMS sent through a paired phone. Received SMS never reach the server. */
@Entity('sim_messages')
@Index('IDX_sim_messages_business_created', ['businessId', 'createdAt'])
@Index('IDX_sim_messages_phone_created', ['phoneId', 'createdAt'])
export class SimMessage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 36 })
  phoneId: string;

  @Column({ type: 'varchar', length: 20 })
  number: string;

  @Column({ type: 'varchar', length: 200, nullable: true })
  contactName: string | null;

  @Column({ type: 'text' })
  body: string;

  @Column({ type: 'integer', nullable: true })
  simSlot: number | null;

  @Column({ type: 'varchar', length: 10 })
  status: SimMessageStatus;

  @Column({ type: 'varchar', length: 200, nullable: true })
  error: string | null;

  @Column({ type: 'varchar', length: 36, nullable: true })
  requestedBy: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
