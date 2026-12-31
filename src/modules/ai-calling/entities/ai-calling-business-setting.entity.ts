import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * One business's own AI calling setup: `providers.config` (only the engine choices it changed, as JSON)
 * and `secret.<NAME>` (encrypted keys). Anything not here comes from the platform rows in
 * ai_calling_settings (see ProviderSettingsService.resolve).
 */
@Entity('ai_calling_business_settings')
export class AiCallingBusinessSetting {
  @PrimaryColumn({ type: 'varchar', length: 36 })
  businessId: string;

  @PrimaryColumn({ type: 'varchar', length: 60 })
  key: string;

  @Column({ type: 'text' })
  value: string;

  @UpdateDateColumn()
  updatedAt: Date;
}
