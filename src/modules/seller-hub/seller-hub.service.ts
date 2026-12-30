import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createLogger } from '../../common/services/logger.service';
import { isUniqueConstraintError } from '../../common/utils/unique-constraint.util';
import { AuditService } from '../audit/audit.service';
import { CreatePlatformDto, SaveChannelDto, SavePlatformDto } from './dto/seller-hub.dto';
import { SellerChannel } from './entities/seller-channel.entity';
import { SellerPlatform } from './entities/seller-platform.entity';
import { logSellerChange } from './seller-change-log';
import { SEED_PLATFORMS } from './seller-platforms';
import { DEFAULT_IMAGE_RULES, DEFAULT_LISTING_RULES, isPercentFee } from './seller-rules';

const MAX_CHANNELS = 200;
const DAY_MS = 24 * 60 * 60_000;

/** Without what is not set or is the usual limit, so a later change of the usual limit reaches this marketplace too. */
function different<T extends object>(rules: { [K in keyof T]?: T[K] | null }, usual: T): Partial<T> {
  const keys = (Object.keys(usual) as (keyof T)[]).filter(
    k => (rules[k] ?? null) !== null && JSON.stringify(rules[k]) !== JSON.stringify(usual[k]),
  );
  return Object.fromEntries(keys.map(k => [k, rules[k]])) as Partial<T>;
}

@Injectable()
export class SellerHubService implements OnModuleInit {
  private readonly logger = createLogger('SellerHubService');

  constructor(
    @InjectRepository(SellerPlatform, 'data') private readonly platforms: Repository<SellerPlatform>,
    @InjectRepository(SellerChannel, 'data') private readonly channels: Repository<SellerChannel>,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.seedPlatforms();
    } catch (err) {
      // The rest of the server must start without the marketplace list.
      this.logger.error(`Could not write the marketplace list: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Fills an empty table once, so an edit of the super admin is never overwritten. */
  async seedPlatforms(): Promise<void> {
    if (await this.platforms.count()) return;
    await this.platforms.insert(SEED_PLATFORMS.map((p, i) => ({ ...p, isActive: true, sortOrder: (i + 1) * 10 })));
  }

  listPlatforms(includeHidden: boolean): Promise<SellerPlatform[]> {
    return this.platforms.find({
      where: includeHidden ? {} : { isActive: true },
      order: { sortOrder: 'ASC', name: 'ASC' },
    });
  }

  async createPlatform(dto: CreatePlatformDto): Promise<SellerPlatform> {
    const values = this.clean(dto);
    const sortOrder = ((await this.platforms.maximum('sortOrder')) ?? 0) + 10;
    try {
      await this.platforms.insert({ ...values, id: dto.id, sortOrder });
    } catch (err) {
      if (isUniqueConstraintError(err)) throw new ConflictException('A marketplace with this id already exists');
      throw err;
    }
    logSellerChange(this.audit, { record: 'marketplace', id: dto.id }, null, values);
    return this.platforms.findOneByOrFail({ id: dto.id });
  }

  async updatePlatform(id: string, dto: SavePlatformDto): Promise<SellerPlatform> {
    const row = await this.platforms.findOneBy({ id });
    if (!row) throw new NotFoundException('Marketplace not found');
    const before = { ...row };
    const saved = await this.platforms.save(Object.assign(row, this.clean(dto)));
    logSellerChange(this.audit, { record: 'marketplace', id }, before, saved);
    return saved;
  }

  listChannels(businessId: string): Promise<SellerChannel[]> {
    return this.channels.find({ where: { businessId }, order: { updatedAt: 'DESC' }, take: MAX_CHANNELS });
  }

  async saveChannel(businessId: string, platformId: string, dto: SaveChannelDto): Promise<SellerChannel> {
    const key = { businessId, platformId };
    const row = await this.channels.findOneBy(key);
    if (row) return this.change(row, dto);

    // A hidden marketplace takes no new applications; one a business already tracks stays editable.
    if (!(await this.platforms.existsBy({ id: platformId, isActive: true })))
      throw new NotFoundException('Marketplace not found');
    const first = this.apply(this.channels.create({ ...key, status: 'not_started', doneSteps: [] }), dto);
    try {
      // insert, not save: save opens a transaction, and on SQLite two saves at the same time share it.
      await this.channels.insert(first);
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
      return this.change(await this.channels.findOneByOrFail(key), dto);
    }
    logSellerChange(this.audit, { record: 'application', businessId, id: platformId }, null, first);
    return this.channels.findOneByOrFail(key);
  }

  /** Only what was sent, not save(row): that would undo a change saved meanwhile, or bring back an erased row. */
  private async change(before: SellerChannel, dto: SaveChannelDto): Promise<SellerChannel> {
    const { businessId, platformId } = before;
    await this.channels.update({ businessId, platformId }, this.apply(new SellerChannel(), dto));
    const row = await this.channels.findOneBy({ businessId, platformId });
    if (!row) throw new NotFoundException('Marketplace not found');
    const after = this.apply({ ...before }, dto);
    logSellerChange(this.audit, { record: 'application', businessId, id: platformId }, before, after);
    return row;
  }

  /** Copies what was sent: undefined leaves a field as it is, null or an empty text clears it. */
  private apply(row: SellerChannel, dto: SaveChannelDto): SellerChannel {
    if (dto.status !== undefined) row.status = dto.status;
    if (dto.doneSteps !== undefined) row.doneSteps = dto.doneSteps;
    for (const field of ['appliedOn', 'sellerId', 'contact', 'panelUrl', 'notes'] as const) {
      if (dto[field] !== undefined) row[field] = dto[field]?.trim() || null;
    }
    return row;
  }

  private clean(dto: SavePlatformDto) {
    const keys = dto.requirements.map(r => r.key).filter(k => k !== 'other');
    if (new Set(keys).size !== keys.length) throw new BadRequestException('A document is in the list twice');
    if (dto.requirements.some(r => r.key === 'other' && !r.note?.trim()))
      throw new BadRequestException('Write the name of the paper in the note');
    // Tomorrow is allowed: in India the day starts before it does in UTC.
    if (dto.lastVerifiedAt > new Date(Date.now() + DAY_MS).toISOString().slice(0, 10))
      throw new BadRequestException('The checked date is in the future');
    for (const r of dto.feeRules) {
      if (isPercentFee(r.kind) ? r.value > 100 : !Number.isInteger(r.value))
        throw new BadRequestException('A fee is at most 100%, or a whole number of paise');
      if ((r.minPaise ?? 0) >= (r.maxPaise ?? Infinity) || (r.minGrams ?? 0) >= (r.maxGrams ?? Infinity))
        throw new BadRequestException('In a fee rule, "from" must be less than "below"');
    }
    const listingRules = different(dto.listingRules, DEFAULT_LISTING_RULES);
    const imageRules = different(dto.imageRules, DEFAULT_IMAGE_RULES);
    const photos = { ...DEFAULT_IMAGE_RULES, ...imageRules };
    if (photos.minPhotos > photos.maxPhotos)
      throw new BadRequestException('The fewest photos cannot be more than the most photos');

    return {
      name: dto.name.trim(),
      category: dto.category,
      needsApproval: dto.needsApproval,
      modes: dto.modes,
      capabilities: dto.capabilities,
      apiNote: dto.apiNote.trim(),
      requirements: dto.requirements,
      feeNotes: dto.feeNotes.trim(),
      feeRules: dto.feeRules.map(r => ({ ...r, category: r.category?.trim() || null, note: r.note?.trim() || null })),
      gstOnFeesPct: dto.gstOnFeesPct,
      listingRules,
      imageRules,
      dispatchSlaHours: dto.dispatchSlaHours,
      signupUrl: dto.signupUrl,
      panelUrl: dto.panelUrl,
      feeSourceUrl: dto.feeSourceUrl,
      docsSourceUrl: dto.docsSourceUrl,
      lastVerifiedAt: dto.lastVerifiedAt,
      isActive: dto.isActive,
    };
  }
}
