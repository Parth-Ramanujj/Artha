import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { isUniqueConstraintError } from '../../common/utils/unique-constraint.util';
import { AuditService } from '../audit/audit.service';
import { SaveSellerProfileDto } from './dto/seller-profile.dto';
import { SellerProfile } from './entities/seller-profile.entity';
import { logSellerChange } from './seller-change-log';
import { isGstin, isIfsc, isPan } from './seller-validators';

@Injectable()
export class SellerProfileService {
  constructor(
    @InjectRepository(SellerProfile, 'data') private readonly profiles: Repository<SellerProfile>,
    private readonly audit: AuditService,
  ) {}

  async get(businessId: string): Promise<SellerProfile> {
    return (await this.profiles.findOneBy({ businessId })) ?? this.empty(businessId);
  }

  async save(businessId: string, dto: SaveSellerProfileDto): Promise<SellerProfile> {
    const row = await this.profiles.findOneBy({ businessId });
    if (row) return this.change(row, dto);
    const first = this.merge(this.empty(businessId), dto);
    try {
      // insert, not save: see SellerHubService.saveChannel.
      await this.profiles.insert(first);
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
      return this.change(await this.profiles.findOneByOrFail({ businessId }), dto);
    }
    logSellerChange(this.audit, { record: 'details', businessId }, null, first);
    return this.profiles.findOneByOrFail({ businessId });
  }

  /** Only what was sent, not save(row): see SellerHubService.change. */
  private async change(row: SellerProfile, dto: SaveSellerProfileDto): Promise<SellerProfile> {
    const after = this.merge({ ...row }, dto); // checks the whole row
    const { affected } = await this.profiles.update(
      { businessId: row.businessId },
      this.merge(new SellerProfile(), dto),
    );
    if (affected) logSellerChange(this.audit, { record: 'details', businessId: row.businessId }, row, after);
    return this.get(row.businessId);
  }

  private empty(businessId: string): SellerProfile {
    return this.profiles.create({
      businessId,
      legalName: null,
      businessType: null,
      gstin: null,
      enrolmentId: null,
      pan: null,
      brandName: null,
      trademarkNo: null,
      bankHolder: null,
      bankLast4: null,
      bankIfsc: null,
      email: null,
      phone: null,
      addresses: [],
    });
  }

  /** Copies what was sent, then checks the whole row: a new PAN must fit the GSTIN saved earlier. */
  private merge(row: SellerProfile, dto: SaveSellerProfileDto): SellerProfile {
    if (dto.businessType !== undefined) row.businessType = dto.businessType;
    if (dto.addresses !== undefined) row.addresses = dto.addresses ?? [];
    for (const field of [
      'legalName',
      'gstin',
      'enrolmentId',
      'pan',
      'brandName',
      'trademarkNo',
      'bankHolder',
      'bankLast4',
      'bankIfsc',
      'email',
      'phone',
    ] as const) {
      const value = dto[field];
      if (value !== undefined) row[field] = value;
    }

    if (row.gstin && !isGstin(row.gstin))
      throw new BadRequestException('This GSTIN is not valid. Check all 15 characters.');
    if (row.pan && !isPan(row.pan)) throw new BadRequestException('This PAN is not valid.');
    if (row.bankIfsc && !isIfsc(row.bankIfsc)) throw new BadRequestException('This IFSC is not valid.');
    if (row.gstin && row.pan && row.gstin.slice(2, 12) !== row.pan)
      throw new BadRequestException('The PAN does not match the GSTIN. Characters 3 to 12 of the GSTIN are the PAN.');
    return row;
  }
}
