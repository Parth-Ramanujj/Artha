import { BadRequestException, ConflictException, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { DataSource, Not } from 'typeorm';
import { createLogger } from '../../common/services/logger.service';
import { WorkforceHire } from '../ai-workforce/entities/workforce-hire.entity';
import { AuthService } from '../auth/auth.service';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { UserAccount } from '../auth/entities/user-account.entity';
import { BusinessService } from '../business/business.service';
import { Business } from '../business/entities/business.entity';
import { TRIAL_PLAN, trialEndOf } from '../business/trial';
import { Session, SessionStatus } from '../session/entities/session.entity';
import { SessionService } from '../session/session.service';
import type { StartTrialDto } from './trial.dto';

/** How long an ended trial's workspace waits, closed, so the person can still buy and keep what they set up. */
const KEEP_MS = 7 * 86_400_000;
const TICK_MS = 60_000;

/**
 * Trials: one API key that opens only the chosen pages, in a new empty workspace of its own, so the person can
 * never see the owner's data. At the end the key stops, the workspace is switched off and its WhatsApp number is
 * stopped; a week later it is erased. It becomes a normal workspace instead, and is never erased, when the owner
 * gives it a longer key, a login or an agent, or switches it on again.
 */
@Injectable()
export class TrialService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = createLogger('Trial');
  private timer?: NodeJS.Timeout;
  private sweeping = false;

  constructor(
    @InjectDataSource('data') private readonly data: DataSource,
    @InjectDataSource('main') private readonly main: DataSource,
    private readonly businesses: BusinessService,
    private readonly auth: AuthService,
    private readonly moduleRef: ModuleRef,
  ) {}

  onModuleInit() {
    // shortcut: in-process timer like the other background jobs; two replicas would both run it, move to a queue lock then.
    this.timer = setInterval(() => void this.sweep(), TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async start(dto: StartTrialDto): Promise<{ apiKey: ApiKey; rawKey: string; workspace: Business }> {
    const expiresAt = new Date(dto.expiresAt);
    if (expiresAt <= new Date()) throw new BadRequestException('expiresAt must be in the future');
    const workspace = await this.businesses.create({
      // Names are unique, and the same person may get a second trial.
      name: `${dto.name} · trial ${randomUUID().slice(0, 8)}`,
      plan: TRIAL_PLAN,
      settings: { maxSessions: 1, trialEndsAt: expiresAt.toISOString() },
    });
    try {
      const key = await this.auth.createApiKey({
        name: dto.name,
        role: dto.role ?? ApiKeyRole.OPERATOR,
        businessId: workspace.id,
        allowedFeatures: [...new Set(dto.pages)],
        expiresAt: expiresAt.toISOString(),
      });
      return { ...key, workspace };
    } catch (err) {
      await this.businesses.remove(workspace.id);
      throw err;
    }
  }

  /** Closes trials that are over, erases the ones that ended a week ago and keeps the ones that were bought. */
  async sweep(now = Date.now()): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      for (const workspace of await this.data.getRepository(Business).findBy({ plan: TRIAL_PLAN })) {
        const end = trialEndOf(workspace)?.getTime();
        if (end === undefined) continue;
        await this.settle(workspace, end, now).catch(err =>
          this.logger.warn('Could not close a trial; trying again in a minute', this.about(workspace.id, err)),
        );
      }
    } catch (err) {
      this.logger.warn('Could not look for ended trials', { error: String(err) });
    } finally {
      this.sweeping = false;
    }
  }

  private about(businessId: string, err: unknown) {
    return { businessId, error: err instanceof Error ? err.message : String(err) };
  }

  private async settle(workspace: Business, end: number, now: number): Promise<void> {
    const businessId = workspace.id;
    const { trialEndsAt: _end, trialClosed, maxSessions: _max, ...settings } = workspace.settings ?? {};
    const keys = await this.main.getRepository(ApiKey).findBy({ businessId });
    const bought =
      (trialClosed && workspace.isActive) ||
      keys.some(k => k.isActive && (!k.expiresAt || k.expiresAt.getTime() > end)) ||
      (await this.main.getRepository(UserAccount).existsBy({ businessId, isActive: true })) ||
      (await this.data.getRepository(WorkforceHire).existsBy({ customerBusinessId: businessId }));
    if (bought) {
      await this.businesses.update(businessId, { plan: 'free', isActive: true, settings });
      return;
    }
    // Revoking the key ends the trial early. No key at all says nothing: the owner may have restored the server.
    const revoked = keys.length > 0 && !keys.some(k => k.isActive);
    if (end > now && !revoked) return;

    if (workspace.isActive) {
      await this.businesses.update(businessId, {
        isActive: false,
        settings: { ...workspace.settings, trialClosed: true },
      });
    }
    // Every time, not once: a server restart starts linked numbers again.
    const numbers = await this.data
      .getRepository(Session)
      .find({ where: { businessId, status: Not(SessionStatus.DISCONNECTED) }, select: { id: true } });
    for (const n of numbers) await this.moduleRef.get(SessionService, { strict: false }).stop(n.id);
    if (end + KEEP_MS > now) return;

    try {
      await this.businesses.remove(businessId);
    } catch (err) {
      if (!(err instanceof ConflictException)) throw err;
      // Money in its wallet: the person paid, so this is a customer now. Its workspace stays, switched off.
      await this.businesses.update(businessId, { plan: 'free', settings });
      this.logger.warn('Kept the workspace of an ended trial', this.about(businessId, err));
      return;
    }
    for (const k of keys) await this.auth.delete(k.id).catch(() => undefined);
  }
}
