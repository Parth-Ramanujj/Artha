import { ConflictException, Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { BusinessService } from '../business/business.service';
import { CannedResponse } from './entities/canned-response.entity';
import { CreateCannedResponseDto, UpdateCannedResponseDto } from './dto/canned-response.dto';

/** The page says so when it gets this many (CANNED_RESPONSE_LIMIT in the dashboard). */
const MAX_LISTED = 500;

/** "/Welcome" and "welcome" are the same shortcut to the person typing it. */
const shortcutKey = (shortcut: string): string => shortcut.trim().replace(/^\/+/, '').toLowerCase();

@Injectable()
export class CannedResponseService {
  constructor(
    @InjectRepository(CannedResponse, 'data')
    private readonly repo: Repository<CannedResponse>,
    private readonly businessService: BusinessService,
  ) {}

  /** Replies saved by an older version without a business ('') belong to the default business, not to everyone. */
  private async ownerIds(businessId: string): Promise<string[]> {
    const fallback = await this.businessService.getOrCreateDefaultBusiness();
    return businessId === fallback.id ? [businessId, ''] : [businessId];
  }

  async findAll(
    businessId: string,
    opts: { category?: string; search?: string; limit?: number; offset?: number } = {},
  ): Promise<CannedResponse[]> {
    const qb = this.repo
      .createQueryBuilder('cr')
      .where('cr.businessId IN (:...owners)', { owners: await this.ownerIds(businessId) });

    if (opts.category) qb.andWhere('cr.category = :category', { category: opts.category });
    if (opts.search) {
      qb.andWhere('(cr.title LIKE :s OR cr.shortcut LIKE :s OR cr.content LIKE :s)', { s: `%${opts.search}%` });
    }

    qb.orderBy('cr.title', 'ASC');
    const { limit, offset } = opts;
    qb.take(limit && limit > 0 ? Math.min(limit, MAX_LISTED) : MAX_LISTED);
    if (offset && offset > 0) qb.skip(offset);

    return qb.getMany();
  }

  async findOne(id: string, businessId: string): Promise<CannedResponse> {
    const item = await this.repo.findOne({ where: { id } });
    if (!item) throw new NotFoundException('Canned response not found');
    if (!(await this.ownerIds(businessId)).includes(item.businessId)) throw new ForbiddenException('Not authorized');
    return item;
  }

  async findByShortcut(businessId: string, shortcut: string): Promise<CannedResponse | null> {
    return this.repo.findOne({ where: { businessId, shortcut } });
  }

  async create(businessId: string, dto: CreateCannedResponseDto, createdBy?: string): Promise<CannedResponse> {
    await this.assertShortcutFree(businessId, dto.shortcut);
    const item = this.repo.create({
      businessId,
      ...dto,
      createdBy: createdBy ?? null,
    });
    return this.repo.save(item);
  }

  async update(id: string, businessId: string, dto: UpdateCannedResponseDto): Promise<CannedResponse> {
    const item = await this.findOne(id, businessId);
    if (dto.title !== undefined) item.title = dto.title;
    if (dto.shortcut !== undefined) {
      // Only a changed shortcut is checked, so duplicates saved earlier can still be edited.
      if (shortcutKey(dto.shortcut) !== shortcutKey(item.shortcut)) {
        await this.assertShortcutFree(businessId, dto.shortcut);
      }
      item.shortcut = dto.shortcut;
    }
    if (dto.content !== undefined) item.content = dto.content;
    if (dto.category !== undefined) item.category = dto.category ?? null;
    return this.repo.save(item);
  }

  // shortcut: two saves at the same instant can both pass; a unique index on (businessId, shortcut) closes that.
  private async assertShortcutFree(businessId: string, shortcut: string): Promise<void> {
    const rows = await this.repo.find({
      where: { businessId: In(await this.ownerIds(businessId)) },
      select: { id: true, shortcut: true },
    });
    if (rows.some(r => shortcutKey(r.shortcut) === shortcutKey(shortcut))) {
      throw new ConflictException(`The shortcut /${shortcutKey(shortcut)} is already used by another quick reply`);
    }
  }

  async remove(id: string, businessId: string): Promise<void> {
    const item = await this.findOne(id, businessId);
    await this.repo.remove(item);
  }
}
