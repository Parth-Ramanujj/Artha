import { Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, FindOperator, IsNull, LessThan, MoreThan, Repository } from 'typeorm';
import { createLogger } from '../../common/services/logger.service';
import { WorkforceLimitsService } from '../ai-workforce/workforce-limits.service';
import { BusinessService } from '../business/business.service';
import { notSuspended } from '../business/suspended';
import { localDay } from '../growth/growth-rules';
import { SellerDocument } from './entities/seller-document.entity';
import { SellerAlertsService } from './insights/seller-alerts.service';
import type { DocumentType } from './seller-platforms';
import { SellerTickService } from './seller-tick.service';

const CHECK_INTERVAL_MS = 60 * 60_000;
const BATCH = 200;
const DAY_MS = 24 * 60 * 60_000;

const TYPE_NAME: Record<DocumentType, string> = {
  gst_certificate: 'GST certificate',
  pan_card: 'PAN card',
  cancelled_cheque: 'Cancelled cheque',
  address_proof: 'Address proof',
  business_proof: 'Business proof',
  id_proof: 'ID proof',
  signature: 'Signature',
  brand_proof: 'Trademark certificate or brand letter',
  trademark: 'Trademark certificate',
  brand_authorisation: 'Brand authorisation letter',
  logo: 'Brand logo',
  barcode: 'Barcode',
  fssai: 'FSSAI licence',
  manufacturing_licence: 'Cosmetics manufacturing licence',
  legal_metrology: 'Legal Metrology certificate',
  iec: 'Import Export Code (IEC)',
  payoneer: 'Payoneer account',
  tan: 'TAN',
  cin: 'CIN',
  other: 'Other paper',
};

/** Warns a business 30 days, 7 days and 1 day before a paper expires, and after it, once each. */
@Injectable()
export class DocumentExpiryService implements OnModuleInit {
  private readonly logger = createLogger('DocumentExpiryService');
  private nextCheckAt = 0;

  constructor(
    @InjectRepository(SellerDocument, 'data') private readonly documents: Repository<SellerDocument>,
    private readonly alerts: SellerAlertsService,
    private readonly businesses: BusinessService,
    private readonly ticks: SellerTickService,
    @Optional() private readonly limits?: WorkforceLimitsService,
  ) {}

  onModuleInit() {
    this.ticks.add('Expiring papers', async now => {
      if (now.getTime() < this.nextCheckAt) return;
      this.nextCheckAt = now.getTime() + CHECK_INTERVAL_MS;
      await this.tick(now);
    });
  }

  /** Returns how many warnings were sent. */
  async tick(now = new Date()): Promise<number> {
    let sent = 0;
    try {
      const today = localDay('Asia/Kolkata', now).date;
      const day = (offset: number) => new Date(Date.parse(today) + offset * DAY_MS).toISOString().slice(0, 10);
      // The ranges do not overlap: a paper first seen after its date gets the last warning only.
      const stages: [stage: number, expiresOn: FindOperator<string>][] = [
        [0, LessThan(today)],
        [1, Between(today, day(1))],
        [7, Between(day(2), day(7))],
        [30, Between(day(8), day(30))],
      ];
      const active = await notSuspended(this.businesses);
      for (const [stage, expiresOn] of stages) {
        const due = await this.documents.find({
          where: [
            { ...active, expiresOn, notifiedStage: IsNull() },
            { ...active, expiresOn, notifiedStage: MoreThan(stage) },
          ],
          order: { expiresOn: 'ASC' },
          take: BATCH,
        });
        for (const row of due) {
          try {
            // Still marked as warned, or the papers of ended customers would fill every batch.
            if (!(await this.limits?.planEnded(row.businessId, 'seller'))) {
              await this.warn(row, stage);
              sent++;
            }
            await this.markWarned(row, stage);
          } catch (error) {
            this.logger.warn(`Expiry warning failed for paper ${row.id}: ${error}`);
          }
        }
      }
    } catch (error) {
      this.logger.error(`Expiry check failed: ${error}`);
    }
    return sent;
  }

  private async warn(row: SellerDocument, stage: number): Promise<void> {
    const date = row.expiresOn!.split('-').reverse().join('-');
    const key = `paper:${row.id}:${row.expiresOn}:${stage}`;
    // Everyone with Notifications reads this, also without sellerPapers: so neither the label nor the number.
    const text = `${TYPE_NAME[row.type]} ${stage ? 'expires' : 'expired'} on ${date}. Renew it and update it in Documents.`;
    const raised = await this.alerts.raise(row.businessId, [
      { key, level: stage <= 7 ? 'error' : 'warning', text, link: 'documents' },
    ]);
    // raise() never throws: without this check a paper would count as warned although nothing was saved.
    if (!raised.length && !(await this.alerts.has(row.businessId, key))) throw new Error('the alert was not saved');
  }

  private async markWarned(row: SellerDocument, stage: number): Promise<void> {
    // Matched on the date, and not save(row): the customer may have changed the date in the meantime.
    await this.documents.update({ id: row.id, expiresOn: row.expiresOn! }, { notifiedStage: stage });
  }
}
