import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThan, LessThanOrEqual, Not, Repository, type FindOperator } from 'typeorm';
import { isUniqueConstraintError } from '../../../common/utils/unique-constraint.util';
import { SellerJob, type JobStatus, type JobType } from '../entities/seller-job.entity';
import type { AdapterError } from './adapter';
import { backoffMs, MAX_ATTEMPTS } from './sync-rules';

/** A job left running by a crash runs again after this. */
const LEASE_MS = 10 * 60_000;
export const KEEP_JOBS = 3000;
const PAGE_SIZE = 50;
const CHUNK = 400;

/** What a job is about; the value in it is for people, the run itself takes the newest one from the catalog. */
export interface JobPayload extends Record<string, unknown> {
  skuId?: string;
  sku?: string;
  qty?: number;
  pricePaise?: number;
}

export interface NewJob {
  businessId: string;
  connectionId: string;
  type: JobType;
  payload: JobPayload;
}

type JobAbout = Pick<SellerJob, 'type' | 'connectionId' | 'payload'>;
const keyOf = (job: JobAbout) => {
  const { skuId } = job.payload as JobPayload;
  return [job.type, job.connectionId, ...(skuId ? [skuId] : [])].join(':');
};
/** Kept by a job that gave up or was cancelled by a person, so that the same value is not queued again by itself. */
const stoppedKeyOf = (job: JobAbout) => `stopped:${keyOf(job)}`;

/** `<this><sku id>` is the key of a waiting job. */
export const waitingPrefix = (type: JobType, connectionId: string) => `${type}:${connectionId}:`;

export interface JobView {
  id: string;
  connectionId: string;
  type: JobType;
  status: JobStatus;
  payload: JobPayload;
  attempts: number;
  maxAttempts: number;
  /** null: it does not wait. */
  nextRunAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}

export const jobView = (j: SellerJob): JobView => ({
  id: j.id,
  connectionId: j.connectionId,
  type: j.type,
  status: j.status,
  payload: j.payload,
  attempts: j.attempts,
  maxAttempts: j.maxAttempts,
  nextRunAt: j.status === 'queued' ? j.nextRunAt : null,
  lastError: j.lastError,
  createdAt: j.createdAt,
  finishedAt: j.finishedAt,
});

/** The queue: one waiting job for each key, tried up to 6 times. What a job does is in SellerSyncService. */
@Injectable()
export class SellerJobsService {
  constructor(@InjectRepository(SellerJob, 'data') private readonly jobs: Repository<SellerJob>) {}

  /**
   * All of one type. A job for the same thing that still waits gets the new value, and all its tries again; one that
   * runs now is followed by a second one. Reading orders has no value: there the pauses after a failure stay.
   */
  async add(rows: NewJob[], now: Date): Promise<void> {
    const renewed = rows[0]?.type === 'pull_orders' ? ['payload'] : ['payload', 'attempts', 'nextRunAt', 'lastError'];
    for (let i = 0; i < rows.length; i += CHUNK)
      await this.jobs
        .createQueryBuilder()
        .insert()
        .values(
          rows.slice(i, i + CHUNK).map(row => ({
            ...row,
            payload: row.payload as never,
            queuedKey: keyOf(row),
            maxAttempts: MAX_ATTEMPTS,
            nextRunAt: now,
            createdAt: now,
          })),
        )
        .orUpdate(renewed, ['queuedKey'])
        .updateEntity(false)
        .execute();
  }

  /**
   * Orders first, because they take stock, then stock, then prices; of each the longest waiting first. Otherwise a new
   * price for everything would hold back a sold out SKU for hours. `early`: also those that wait after a failure.
   */
  due(connectionId: string, now: Date, limit: number, early = false): Promise<SellerJob[]> {
    return this.jobs
      .createQueryBuilder('j')
      .where({ connectionId, status: 'queued', ...(!early && { nextRunAt: LessThanOrEqual(now) }) })
      .addSelect("CASE j.type WHEN 'pull_orders' THEN 0 WHEN 'push_stock' THEN 1 ELSE 2 END", 'turn')
      .orderBy('turn', 'ASC')
      .addOrderBy('j.nextRunAt', 'ASC')
      .limit(limit)
      .getMany();
  }

  /** False: another run has it, or it was cancelled. */
  async claim(job: SellerJob, now: Date): Promise<boolean> {
    const { affected } = await this.jobs.update(
      { id: job.id, status: 'queued' },
      {
        status: 'running',
        queuedKey: null,
        attempts: job.attempts + 1,
        nextRunAt: new Date(now.getTime() + LEASE_MS),
      },
    );
    if (affected) job.attempts++;
    return !!affected;
  }

  async done(job: SellerJob, payload: JobPayload, now: Date): Promise<void> {
    await this.jobs.update(
      { id: job.id },
      { status: 'done', payload: payload as never, lastError: null, finishedAt: now },
    );
    await this.letGo(job);
  }

  /** The thing it was about is gone. */
  async drop(job: SellerJob, why: string, now: Date): Promise<void> {
    await this.jobs.update({ id: job.id }, { status: 'cancelled', lastError: why, finishedAt: now });
    await this.letGo(job);
  }

  async fail(
    job: SellerJob,
    error: Pick<AdapterError, 'message' | 'retryable'>,
    now: Date,
  ): Promise<'dead' | 'queued'> {
    const lastError = error.message.slice(0, 300);
    if (!error.retryable || job.attempts >= job.maxAttempts) {
      await this.letGo(job);
      await this.jobs.update(
        { id: job.id },
        { status: 'dead', queuedKey: stoppedKeyOf(job), lastError, finishedAt: now },
      );
      return 'dead';
    }
    const wait = backoffMs(job.attempts, Math.random() * 2 - 1);
    await this.queueAgain(job, { lastError, nextRunAt: new Date(now.getTime() + wait) }, now);
    return 'queued';
  }

  /** Jobs whose run never came to an end. `busy`: connections that are really still working. */
  async recover(now: Date, busy: string[]): Promise<void> {
    const lost = await this.jobs.find({
      where: {
        status: 'running',
        nextRunAt: LessThanOrEqual(now),
        ...(busy.length && { connectionId: Not(In(busy)) }),
      },
    });
    for (const job of lost)
      await this.fail(job, { message: 'Artha was restarted in the middle of this.', retryable: true }, now);
  }

  /** The values that stopped, by SKU: the scan leaves them alone until the value changes or a person says so. */
  async stoppedValues(connectionId: string, type: JobType): Promise<Map<string, number | undefined>> {
    const rows = await this.stopped(connectionId, type);
    return new Map(
      rows.map(({ payload }: { payload: JobPayload }) => [payload.skuId ?? '', payload.qty ?? payload.pricePaise]),
    );
  }

  /** When reading orders last stopped; null: it did not. */
  async pullStoppedAt(connectionId: string): Promise<Date | null> {
    return (await this.stopped(connectionId, 'pull_orders'))[0]?.finishedAt ?? null;
  }

  private stopped(connectionId: string, type: JobType): Promise<SellerJob[]> {
    return this.jobs.findBy({ connectionId, type, status: In(['dead', 'cancelled']), queuedKey: Not(IsNull()) });
  }

  /** The keys work again, or a person asks to send everything: nothing is held back any more. */
  async forgetStopped(connectionId: string): Promise<void> {
    await this.jobs.update({ connectionId, status: 'dead' }, { status: 'cancelled' });
    await this.jobs.update({ connectionId, status: 'cancelled', queuedKey: Not(IsNull()) }, { queuedKey: null });
  }

  /** Switched off: what waits is not sent. */
  async cancelWaiting(connectionId: string, now: Date): Promise<void> {
    await this.jobs.update(
      { connectionId, status: 'queued' },
      { status: 'cancelled', queuedKey: null, finishedAt: now },
    );
  }

  count(where: {
    businessId: string;
    connectionId?: string | FindOperator<string>;
    status: JobStatus;
  }): Promise<number> {
    return this.jobs.countBy(where);
  }

  async list(
    businessId: string,
    filter: { connectionId?: string; status?: JobStatus; type?: JobType; page?: number },
  ): Promise<{ items: JobView[]; total: number; page: number; pageSize: number }> {
    const { connectionId, status, type, page = 1 } = filter;
    const [rows, total] = await this.jobs.findAndCount({
      where: { businessId, ...(connectionId && { connectionId }), ...(status && { status }), ...(type && { type }) },
      order: { createdAt: 'DESC', id: 'ASC' },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    });
    return { items: rows.map(jobView), total, page, pageSize: PAGE_SIZE };
  }

  /** Tries a job that gave up again, from its first attempt. */
  async retry(businessId: string, id: string, now = new Date()): Promise<JobView> {
    const job = await this.byId(businessId, id);
    if (job.status !== 'dead') throw new BadRequestException('Only a job that stopped can be tried again.');
    await this.queueAgain(job, { attempts: 0, lastError: null, finishedAt: null, nextRunAt: now }, now);
    return jobView(await this.byId(businessId, id));
  }

  async cancel(businessId: string, id: string, now = new Date()): Promise<JobView> {
    const job = await this.byId(businessId, id);
    if (job.status === 'queued') {
      await this.letGo(job);
      await this.jobs.update(
        { id, status: 'queued' },
        { status: 'cancelled', queuedKey: stoppedKeyOf(job), finishedAt: now },
      );
    }
    const after = jobView(await this.byId(businessId, id));
    if (after.status !== 'cancelled') throw new BadRequestException('Only a waiting job can be cancelled.');
    return after;
  }

  async removeOf(businessId: string, connectionId: string): Promise<void> {
    await this.jobs.delete({ businessId, connectionId });
  }

  /** Of the finished ones the newest are kept. What waits, runs or gave up stays: it still needs someone. */
  async trim(businessId: string): Promise<void> {
    const finished = { businessId, status: In<JobStatus>(['done', 'cancelled']), queuedKey: IsNull() };
    const [oldest] = await this.jobs.find({
      where: finished,
      order: { finishedAt: 'DESC' },
      select: { id: true, finishedAt: true },
      skip: KEEP_JOBS - 1,
      take: 1,
    });
    if (oldest?.finishedAt) await this.jobs.delete({ ...finished, finishedAt: LessThan(oldest.finishedAt) });
  }

  private async byId(businessId: string, id: string): Promise<SellerJob> {
    const job = await this.jobs.findOneBy({ id, businessId });
    if (!job) throw new NotFoundException('Job not found');
    return job;
  }

  /** An older job that stopped on the same thing has nothing left to do. */
  private async letGo(job: SellerJob): Promise<void> {
    await this.jobs.update({ queuedKey: stoppedKeyOf(job) }, { queuedKey: null, status: 'cancelled' });
  }

  private async queueAgain(
    job: SellerJob,
    changes: Partial<Pick<SellerJob, 'attempts' | 'lastError' | 'finishedAt' | 'nextRunAt'>>,
    now: Date,
  ): Promise<void> {
    try {
      await this.jobs.update({ id: job.id }, { ...changes, status: 'queued', queuedKey: keyOf(job) });
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
      await this.jobs.update(
        { id: job.id },
        {
          status: 'cancelled',
          queuedKey: null,
          lastError: 'A newer job took its place.',
          finishedAt: now,
        },
      );
    }
  }
}
