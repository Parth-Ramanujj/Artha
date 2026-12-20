import { Entity, Column, PrimaryColumn, CreateDateColumn, Index } from 'typeorm';

/** One row per counted use, kept here because customers can delete their chats and posts. */
@Entity('workforce_usage')
@Index('IDX_workforce_usage_business_metric_created', ['businessId', 'metric', 'createdAt'])
export class WorkforceUsage {
  @PrimaryColumn({ type: 'varchar', length: 36 })
  id: string;

  @Column({ type: 'varchar', length: 36 })
  businessId: string;

  @Column({ type: 'varchar', length: 20 })
  metric: string;

  @CreateDateColumn()
  createdAt: Date;
}
