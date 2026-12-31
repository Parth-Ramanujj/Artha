import { Entity, Column, PrimaryColumn, CreateDateColumn, Index } from 'typeorm';

/** A business a partner created for one of its own customers. Only that partner can manage it. */
@Entity('workforce_customers')
@Index('UQ_workforce_customers_partner_external', ['partnerId', 'externalId'], { unique: true })
export class WorkforceCustomer {
  /** The customer's business id. */
  @PrimaryColumn({ type: 'varchar', length: 36 })
  businessId: string;

  @Index()
  @Column({ type: 'varchar', length: 36 })
  partnerId: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  /** The partner's own id for this customer, so their system can find it again. */
  @Column({ type: 'varchar', length: 100, nullable: true })
  externalId: string | null;

  @CreateDateColumn()
  createdAt: Date;
}
