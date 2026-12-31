import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** A list of people to call, uploaded on the dashboard or from the SIM phone app. Kept apart from Contacts. */
@Entity('call_lists')
@Index('IDX_call_lists_business', ['businessId'])
export class CallList {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  /** 'dashboard' or 'phone'. */
  @Column({ type: 'varchar', length: 10, default: 'dashboard' })
  source: string;

  @CreateDateColumn()
  createdAt: Date;
}
