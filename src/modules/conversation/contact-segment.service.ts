import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository, SelectQueryBuilder } from 'typeorm';
import { ContactSegment } from './entities/contact-segment.entity';
import { Contact } from './entities/contact.entity';
import { CreateContactSegmentDto, UpdateContactSegmentDto } from './dto/contact-segment.dto';
import { scalarToString } from '../../common/utils/scalar-string';

const MEMBER_BATCH = 1000;

/** Filters saved before they were checked can hold anything. */
const isUnderstood = ([key, value]: [string, unknown]): boolean => {
  if (value === null) return true;
  if (key === 'tags') return Array.isArray(value);
  if (key === 'hasEmail' || key === 'hasPhone') return typeof value === 'boolean';
  return key === 'nameContains' && typeof value === 'string';
};

@Injectable()
export class ContactSegmentService {
  constructor(
    @InjectRepository(ContactSegment, 'data')
    private readonly segmentRepo: Repository<ContactSegment>,
    @InjectRepository(Contact, 'data')
    private readonly contactRepo: Repository<Contact>,
  ) {}

  async findAll(businessId: string, opts: { limit?: number; offset?: number } = {}): Promise<ContactSegment[]> {
    const qb = this.segmentRepo.createQueryBuilder('s').where('s.businessId = :businessId', { businessId });
    qb.orderBy('s.name', 'ASC');
    qb.take(opts.limit ?? 50);
    if (opts.offset) qb.skip(opts.offset);
    return Promise.all((await qb.getMany()).map(seg => this.withCount(seg)));
  }

  async findOne(id: string, businessId: string): Promise<ContactSegment> {
    return this.withCount(await this.findOwn(id, businessId));
  }

  private async findOwn(id: string, businessId: string): Promise<ContactSegment> {
    const seg = await this.segmentRepo.findOne({ where: { id } });
    if (!seg) throw new NotFoundException('Segment not found');
    if (seg.businessId !== businessId) throw new ForbiddenException('Not authorized');
    return seg;
  }

  async create(businessId: string, dto: CreateContactSegmentDto, createdBy?: string): Promise<ContactSegment> {
    const seg = this.segmentRepo.create({
      businessId,
      ...dto,
      filters: dto.filters && { ...dto.filters },
      createdBy: createdBy ?? null,
    });
    const saved = await this.segmentRepo.save(seg);
    return this.findOne(saved.id, businessId);
  }

  async update(id: string, businessId: string, dto: UpdateContactSegmentDto): Promise<ContactSegment> {
    const seg = await this.findOwn(id, businessId);
    Object.assign(seg, dto);
    const saved = await this.segmentRepo.save(seg);
    return this.findOne(saved.id, businessId);
  }

  async remove(id: string, businessId: string): Promise<void> {
    const seg = await this.findOwn(id, businessId);
    await this.segmentRepo.remove(seg);
  }

  async getContacts(
    id: string,
    businessId: string,
    opts: { limit?: number; offset?: number } = {},
  ): Promise<Contact[]> {
    const qb = this.membersOf(await this.findOwn(id, businessId));
    if (!qb) return [];
    // The id settles equal names, so a person never shows on two pages or on none.
    qb.orderBy('c.name', 'ASC').addOrderBy('c.id', 'ASC');
    qb.take(opts.limit ?? 50);
    if (opts.offset) qb.skip(opts.offset);
    return qb.getMany();
  }

  /** Everyone in the segment now, in batches. By id, so a contact changed meanwhile cannot shift the pages. */
  async *eachMember(
    id: string,
    businessId: string,
  ): AsyncGenerator<Pick<Contact, 'id' | 'waContactId' | 'phone' | 'name'>[]> {
    const seg = await this.findOwn(id, businessId);
    for (let after = ''; ;) {
      const qb = this.membersOf(seg)
        ?.select(['c.id', 'c.waContactId', 'c.phone', 'c.name'])
        .orderBy('c.id', 'ASC')
        .take(MEMBER_BATCH);
      if (after) qb?.andWhere('c.id > :after', { after });
      const batch = (await qb?.getMany()) ?? [];
      if (batch.length) yield batch;
      if (batch.length < MEMBER_BATCH) return;
      after = batch[batch.length - 1].id;
    }
  }

  /** Counted on every read: the number saved with the segment goes stale as soon as a contact changes. */
  private async withCount(seg: ContactSegment): Promise<ContactSegment> {
    seg.contactCount = (await this.membersOf(seg)?.getCount()) ?? 0;
    return seg;
  }

  /** The people in a segment, or null when it has no list, no rule, or a rule we do not understand: that means nobody. */
  private membersOf(seg: ContactSegment): SelectQueryBuilder<Contact> | null {
    const qb = this.contactRepo
      .createQueryBuilder('c')
      .where('c.businessId = :businessId', { businessId: seg.businessId });
    if (seg.type === 'static') {
      return seg.staticContactIds?.length ? qb.andWhere('c.id IN (:...ids)', { ids: seg.staticContactIds }) : null;
    }
    const filters = seg.filters;
    if (!filters || !Object.entries(filters).every(isUnderstood)) return null;

    const tags = Array.isArray(filters['tags'])
      ? (filters['tags'] as unknown[]).map(t => scalarToString(t).trim().toLowerCase()).filter(Boolean)
      : [];
    const name = scalarToString(filters['nameContains']);
    if (!tags.length && !filters['hasEmail'] && !filters['hasPhone'] && !name.trim()) return null;
    if (tags.length) {
      // A contact with ANY of the tags. tags is jsonb on Postgres (LIKE needs text) and JSON text on
      // SQLite; matching the quoted value avoids "plan" matching "term_plan".
      qb.andWhere(
        new Brackets(w =>
          tags.forEach((tag, i) =>
            w.orWhere(`LOWER(CAST(c.tags AS TEXT)) LIKE :tag${i}`, { [`tag${i}`]: `%"${tag}"%` }),
          ),
        ),
      );
    }
    if (filters['hasEmail']) qb.andWhere('c.email IS NOT NULL');
    if (filters['hasPhone']) qb.andWhere('c.phone IS NOT NULL');
    if (name.trim()) qb.andWhere('c.name LIKE :name', { name: `%${name}%` });

    return qb;
  }
}
