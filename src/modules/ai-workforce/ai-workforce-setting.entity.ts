import { Entity, Column, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/** Server-wide AI Workforce settings the super admin edits, such as the price list (key 'catalog'). */
@Entity('ai_workforce_settings')
export class AiWorkforceSetting {
  @PrimaryColumn({ type: 'varchar', length: 60 })
  key: string;

  @Column({ type: 'text' })
  value: string;

  @UpdateDateColumn()
  updatedAt: Date;
}
