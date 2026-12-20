import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Feedback } from './entities/feedback.entity';
import { CreateFeedbackDto, SubmitFeedbackViaWhatsAppDto } from './dto/feedback.dto';
import { EngineRegistry } from '../../engine/engine-registry.service';
import { sessionScopeVisible } from '../../common/security/session-scope';

@Injectable()
export class FeedbackService {
  private readonly logger = new Logger(FeedbackService.name);

  constructor(
    @InjectRepository(Feedback, 'data') private readonly repo: Repository<Feedback>,
    @Optional() private readonly engineRegistry?: EngineRegistry,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  async findAll(
    businessId: string,
    opts?: { numbers?: string[] | null; agentName?: string; minRating?: number; limit?: number; offset?: number },
  ) {
    const qb = this.repo
      .createQueryBuilder('f')
      .where('f.businessId = :businessId', { businessId })
      .orderBy('f.createdAt', 'DESC');

    if (opts?.numbers?.length) qb.andWhere('f.sessionId IN (:...numbers)', { numbers: opts.numbers });
    if (opts?.agentName) qb.andWhere('f.agentName = :agent', { agent: opts.agentName });
    if (opts?.minRating) qb.andWhere('f.rating >= :min', { min: opts.minRating });
    if (opts?.limit) qb.take(opts.limit);
    if (opts?.offset) qb.skip(opts.offset);

    return qb.getMany();
  }

  async findOne(id: string, businessId: string, numbers?: string[] | null) {
    const fb = await this.repo.findOne({ where: { id, businessId } });
    if (!fb || !sessionScopeVisible(numbers, fb.sessionId)) throw new NotFoundException('Feedback not found');
    return fb;
  }

  async create(businessId: string, dto: CreateFeedbackDto) {
    const feedback = this.repo.create({ ...dto, businessId });
    return this.repo.save(feedback);
  }

  async getStats(businessId: string, numbers?: string[] | null) {
    const all = await this.repo.find({
      where: { businessId, ...(numbers?.length ? { sessionId: In(numbers) } : {}) },
    });
    const total = all.length;
    if (total === 0) return { total: 0, averageRating: 0, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } };

    const sum = all.reduce((s, f) => s + f.rating, 0);
    const distribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const f of all) {
      if (f.rating >= 1 && f.rating <= 5) distribution[f.rating]++;
    }

    const agentStats: Record<string, { total: number; sum: number; avg: number }> = {};
    for (const f of all) {
      const name = f.agentName || 'Unknown';
      if (!agentStats[name]) agentStats[name] = { total: 0, sum: 0, avg: 0 };
      agentStats[name].total++;
      agentStats[name].sum += f.rating;
    }
    for (const name of Object.keys(agentStats)) {
      agentStats[name].avg = Math.round((agentStats[name].sum / agentStats[name].total) * 10) / 10;
    }

    return {
      total,
      averageRating: Math.round((sum / total) * 10) / 10,
      distribution,
      agentStats,
    };
  }

  // Both services are loaded at call time: a top-level import would close the cycle
  // message -> session -> conversation -> feedback.
  private isOptedOut(businessId: string, dto: SubmitFeedbackViaWhatsAppDto): Promise<boolean> {
    const { CampaignService } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('../campaign/campaign.service') as typeof import('../campaign/campaign.service');
    return this.moduleRef!.get(CampaignService, { strict: false }).isOptedOut(businessId, dto.sessionId, dto.chatId);
  }

  async requestFeedbackViaWhatsApp(businessId: string, dto: SubmitFeedbackViaWhatsAppDto) {
    const engine = this.engineRegistry?.get(dto.sessionId);
    if (!engine) {
      this.logger.warn(`No engine found for session ${dto.sessionId}`);
      return { success: false, reason: 'Session not connected' };
    }

    try {
      if (await this.isOptedOut(businessId, dto))
        return { success: false, reason: 'This contact opted out of messages' };
      const feedbackMsg = [
        '⭐ *How was your experience?*',
        '',
        'Please rate your consultation:',
        '1️⃣ - Poor',
        '2️⃣ - Below Average',
        '3️⃣ - Average',
        '4️⃣ - Good',
        '5️⃣ - Excellent',
        '',
        'Reply with a number (1-5) and optionally add your feedback after it.',
        'Example: "5 Great service!"',
      ].join('\n');

      // The normal send path, so the request shows in the chat and in Message Logs.
      const { MessageService } =
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require('../message/message.service') as typeof import('../message/message.service');
      await this.moduleRef!.get(MessageService, { strict: false }).sendText(dto.sessionId, {
        chatId: dto.chatId,
        text: feedbackMsg,
      });
      return { success: true };
    } catch (error) {
      this.logger.error(`Failed to send feedback request: ${error}`);
      return { success: false, reason: String(error) };
    }
  }

  async remove(id: string, businessId: string, numbers?: string[] | null) {
    const fb = await this.findOne(id, businessId, numbers);
    await this.repo.remove(fb);
  }
}
