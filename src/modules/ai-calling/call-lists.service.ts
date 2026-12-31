import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { createLogger } from '../../common/services/logger.service';
import { AiCallingService } from './ai-calling.service';
import { listBriefing, parseContactsFile, toE164 } from './contacts';
import { AiCall, AiCallOutcome, AiCallStatus } from './entities/ai-call.entity';
import { CallList } from './entities/call-list.entity';
import { CallListContact, LIST_STATUSES, type ListStatus } from './entities/call-list-contact.entity';

/** Rows of one list; more are left out and counted as not read. */
export const MAX_LIST_ROWS = 5_000;
const PAGE_MAX = 100;

export type ListCounts = Partial<Record<ListStatus, number>>;
export type ListWithCounts = CallList & { total: number; counts: ListCounts };

/** What a call changed for the person: from an analysed AI call, or a reply written after a SIM call. */
export interface CallUpdate {
  /** An AI outcome or a SIM reply; 'no_answer' when nobody talked; none for a call nobody has judged yet. */
  status?: ListStatus;
  /** False for a reply written later about a call already counted. */
  counts?: boolean;
  summary?: string | null;
  nextStep?: string | null;
  score?: number | null;
  temperature?: string | null;
  leadId?: string | null;
}

/** The list status an AI call's outcome or a SIM reply stands for. */
export function listStatusOf(outcome: AiCallOutcome | string | null | undefined): ListStatus | undefined {
  if (outcome === AiCallOutcome.NO_CONVERSATION) return 'no_answer';
  return LIST_STATUSES.includes(outcome as ListStatus) ? (outcome as ListStatus) : undefined;
}

/** Statuses a call result may overwrite with 'no_answer': nothing better is known of the person yet. */
const OPEN = new Set<ListStatus>(['new', 'calling', 'no_answer']);

/** Call lists (plan 029): people uploaded with their business, called by hand or by the AI agent. */
@Injectable()
export class CallListsService {
  private readonly logger = createLogger('CallLists');

  constructor(
    @InjectRepository(CallList, 'data') private readonly lists: Repository<CallList>,
    @InjectRepository(CallListContact, 'data') private readonly contacts: Repository<CallListContact>,
    private readonly calling: AiCallingService,
  ) {}

  /** Reads an .xlsx or .csv and saves it as a new list. */
  async upload(
    businessId: string,
    name: string,
    file: { buffer: Buffer; originalname?: string },
    source: 'dashboard' | 'phone',
  ) {
    let parsed;
    try {
      parsed = await parseContactsFile(file.originalname || 'upload.csv', file.buffer);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Could not read this file');
    }
    const rows = parsed.contacts.slice(0, MAX_LIST_ROWS);
    if (!rows.length) throw new BadRequestException('No valid mobile numbers in this file');
    const listName =
      name.trim().slice(0, 150) || (file.originalname ?? '').replace(/\.[^.]+$/, '').slice(0, 150) || 'Call list';
    const list = await this.lists.manager.transaction(async db => {
      const saved = await db.getRepository(CallList).save({ businessId, name: listName, source });
      const repo = db.getRepository(CallListContact);
      for (let i = 0; i < rows.length; i += 200) {
        await repo.save(
          rows.slice(i, i + 200).map(c =>
            repo.create({
              businessId,
              listId: saved.id,
              phone: c.phone,
              name: c.name,
              company: c.company ?? null,
              about: c.about ?? null,
            }),
          ),
        );
      }
      return saved;
    });
    // Counts only: the file holds other people's names and numbers.
    this.logger.log(`Call list ${list.id} (${source}): ${rows.length} people`);
    return {
      list,
      added: rows.length,
      invalid: parsed.invalid,
      duplicates: parsed.duplicates,
      notRead: parsed.notRead + Math.max(0, parsed.contacts.length - MAX_LIST_ROWS),
    };
  }

  async listLists(businessId: string, page = 1, limit = 20): Promise<{ items: ListWithCounts[]; total: number }> {
    const take = Math.min(Math.max(1, limit), PAGE_MAX);
    const [items, total] = await this.lists.findAndCount({
      where: { businessId },
      order: { createdAt: 'DESC' },
      skip: (Math.max(1, page) - 1) * take,
      take,
    });
    const counts = new Map<string, ListCounts>();
    if (items.length) {
      const rows: { listId: string; status: ListStatus; n: string | number }[] = await this.contacts
        .createQueryBuilder('c')
        .select('c.listId', 'listId')
        .addSelect('c.status', 'status')
        .addSelect('COUNT(*)', 'n')
        .where('c.businessId = :businessId', { businessId })
        .andWhere('c.listId IN (:...ids)', { ids: items.map(l => l.id) })
        .groupBy('c.listId')
        .addGroupBy('c.status')
        .getRawMany();
      for (const r of rows) counts.set(r.listId, { ...counts.get(r.listId), [r.status]: Number(r.n) });
    }
    return {
      items: items.map(l => {
        const c = counts.get(l.id) ?? {};
        return { ...l, counts: c, total: Object.values(c).reduce((a, b) => a + (b ?? 0), 0) };
      }),
      total,
    };
  }

  async getList(businessId: string, id: string): Promise<CallList> {
    const list = await this.lists.findOne({ where: { id, businessId } });
    if (!list) throw new NotFoundException('List not found');
    return list;
  }

  async listContacts(
    businessId: string,
    listId: string,
    q: { status?: ListStatus; q?: string; page?: number; limit?: number },
  ): Promise<{ items: CallListContact[]; total: number }> {
    await this.getList(businessId, listId);
    const take = Math.min(Math.max(1, q.limit ?? 50), PAGE_MAX);
    const qb = this.contacts
      .createQueryBuilder('c')
      .where('c.businessId = :businessId AND c.listId = :listId', { businessId, listId })
      .orderBy('c.updatedAt', 'DESC')
      .addOrderBy('c.id', 'ASC')
      .skip((Math.max(1, q.page ?? 1) - 1) * take)
      .take(take);
    if (q.status) qb.andWhere('c.status = :status', { status: q.status });
    const search = q.q?.trim().toLowerCase();
    if (search) {
      qb.andWhere('(LOWER(c.name) LIKE :s OR LOWER(c.company) LIKE :s OR c.phone LIKE :s)', {
        s: `%${search.replace(/[%_\\]/g, '')}%`,
      });
    }
    const [items, total] = await qb.getManyAndCount();
    return { items, total };
  }

  async updateContact(
    businessId: string,
    listId: string,
    contactId: string,
    change: { status?: ListStatus; notes?: string | null },
  ): Promise<CallListContact> {
    const row = await this.contacts.findOne({ where: { id: contactId, listId, businessId } });
    if (!row) throw new NotFoundException('Person not found on this list');
    if (change.status !== undefined) {
      if (!LIST_STATUSES.includes(change.status)) throw new BadRequestException('Unknown status');
      row.status = change.status;
      if (change.status === 'do_not_call') await this.calling.markOptedOut(businessId, row.phone);
    }
    if (change.notes !== undefined) row.notes = change.notes?.trim().slice(0, 1000) || null;
    return this.contacts.save(row);
  }

  /** Queues an AI call for each person to call; each call is told about the person's business. */
  async callList(businessId: string, listId: string, input: { agentId?: string | null; only?: 'new' | 'not_done' }) {
    const list = await this.getList(businessId, listId);
    const statuses: ListStatus[] = input.only === 'not_done' ? ['new', 'no_answer', 'callback'] : ['new'];
    const rows = await this.contacts.find({
      where: { businessId, listId, status: In(statuses) },
      order: { createdAt: 'ASC' },
      take: MAX_LIST_ROWS,
    });
    if (!rows.length) throw new BadRequestException('Nobody on this list is waiting for a call');
    const batch = await this.calling.createBatch(businessId, {
      name: list.name,
      agentId: input.agentId,
      source: 'upload',
      contacts: rows.map(r => ({ phone: r.phone, name: r.name, briefing: listBriefing(r.company, r.about) })),
    });
    const queued = await this.contacts.manager.getRepository(AiCall).find({
      where: { batchId: batch.id, status: AiCallStatus.QUEUED },
      select: { phone: true },
    });
    const phones = queued.map(c => c.phone);
    for (let i = 0; i < phones.length; i += 500) {
      await this.contacts.update(
        { businessId, listId, phone: In(phones.slice(i, i + 500)) },
        { status: 'calling', batchId: batch.id },
      );
    }
    return batch;
  }

  async deleteList(businessId: string, id: string): Promise<void> {
    await this.getList(businessId, id);
    await this.lists.manager.transaction(async db => {
      await db.getRepository(CallListContact).delete({ businessId, listId: id });
      await db.getRepository(CallList).delete({ businessId, id });
    });
  }

  /** Every list row with this number takes what the call brought. "Do not call" is never undone by a call. */
  async recordCall(businessId: string, number: string, update: CallUpdate): Promise<void> {
    const phone = toE164(number) ?? number;
    const rows = await this.contacts.find({ where: { businessId, phone } });
    if (!rows.length) return;
    for (const row of rows) {
      if (update.status && row.status !== 'do_not_call' && (update.status !== 'no_answer' || OPEN.has(row.status))) {
        row.status = update.status;
      }
      if (update.summary !== undefined && update.summary) row.lastSummary = update.summary;
      if (update.nextStep !== undefined) row.nextStep = update.nextStep;
      if (typeof update.score === 'number') row.score = update.score;
      if (update.temperature) row.temperature = update.temperature;
      if (update.leadId) row.leadId = update.leadId;
      if (update.counts !== false) {
        row.calls += 1;
        row.lastCallAt = new Date();
      }
    }
    await this.contacts.save(rows);
    this.calling.sim?.listsChanged?.(businessId);
  }
}
