import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { isUniqueConstraintError } from '../../../common/utils/unique-constraint.util';
import { AuditService } from '../../audit/audit.service';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { DEFAULT_PRICING, SellerSettings, type PricingSettings } from '../entities/seller-settings.entity';
import { OneAtATime } from '../one-at-a-time';
import { logSellerChange } from '../seller-change-log';

/** The one row of settings of a business: its prices, and where its alerts go. */
@Injectable()
export class SellerSettingsService {
  private readonly turns = new OneAtATime();

  constructor(
    @InjectRepository(SellerSettings, 'data') private readonly settings: Repository<SellerSettings>,
    @InjectRepository(SellerPlatform, 'data') private readonly platforms: Repository<SellerPlatform>,
    private readonly audit: AuditService,
  ) {}

  async pricing(businessId: string): Promise<PricingSettings> {
    return { ...DEFAULT_PRICING, ...(await this.settings.findOneBy({ businessId }))?.pricing };
  }

  /** Only what was sent changes. */
  savePricing(businessId: string, changes: Partial<PricingSettings>): Promise<PricingSettings> {
    return this.turns.run(businessId, () => this.savePricingNow(businessId, changes));
  }

  private async savePricingNow(businessId: string, changes: Partial<PricingSettings>): Promise<PricingSettings> {
    const before = await this.pricing(businessId);
    const sent = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined && v !== null));
    const after: PricingSettings = { ...before, ...sent };
    if (after.minMarginPct > after.targetMarginPct)
      throw new BadRequestException('The minimum margin cannot be more than the target margin');
    if (changes.multipliers) after.multipliers = await this.checkMultipliers(changes.multipliers);

    const different = (Object.keys(DEFAULT_PRICING) as (keyof PricingSettings)[]).filter(
      k => JSON.stringify(after[k]) !== JSON.stringify(DEFAULT_PRICING[k]),
    );
    await this.write(businessId, { pricing: Object.fromEntries(different.map(k => [k, after[k]])) });
    logSellerChange(this.audit, { record: 'settings', businessId }, { pricing: before }, { pricing: after });
    return after;
  }

  /** Changes these columns, and makes the row when the business has none yet. */
  async write(businessId: string, changes: Partial<Omit<SellerSettings, 'businessId' | 'updatedAt'>>): Promise<void> {
    if ((await this.settings.update({ businessId }, changes)).affected) return;
    try {
      await this.settings.insert({ pricing: {}, ...changes, businessId });
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
      await this.settings.update({ businessId }, changes);
    }
  }

  private async checkMultipliers(sent: Record<string, number>): Promise<Record<string, number>> {
    const known = new Set((await this.platforms.find({ select: { id: true } })).map(p => p.id));
    for (const [platformId, times] of Object.entries(sent)) {
      if (!known.has(platformId)) throw new BadRequestException('A marketplace in the list does not exist');
      if (typeof times !== 'number' || !(times >= 0.1 && times <= 10))
        throw new BadRequestException('A price multiple is a number from 0.1 to 10');
    }
    // 1 is the same as none.
    return Object.fromEntries(Object.entries(sent).filter(([, times]) => times !== 1));
  }
}
