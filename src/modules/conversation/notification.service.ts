import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type WhereExpressionBuilder } from 'typeorm';
import { Notification, NotificationType } from './entities/notification.entity';
import { CreateNotificationDto } from './dto/notification.dto';
import { createLogger } from '../../common/services/logger.service';
import { BusinessService } from '../business/business.service';
import { sessionScopeVisible } from '../../common/security/session-scope';

/** Hides alerts about numbers outside a key's limit. Alerts about no single number stay visible. */
function onlyNumbers(qb: WhereExpressionBuilder, column: string, numbers?: string[] | null): void {
  if (!numbers?.length) return;
  const own = numbers.map((_, i) => `${column} LIKE :own${i}`).join(' OR ');
  qb.andWhere(`(${column} IS NULL OR ${column} NOT LIKE :tagged OR ${own})`, {
    tagged: '%"sessionId":%',
    ...Object.fromEntries(numbers.map((id, i) => [`own${i}`, `%"sessionId":"${id}"%`])),
  });
}

@Injectable()
export class NotificationService {
  private readonly logger = createLogger('NotificationService');

  constructor(
    @InjectRepository(Notification, 'data')
    private readonly repo: Repository<Notification>,
    private readonly businessService: BusinessService,
  ) {}

  /** A key without a business owns the default one, plus rows saved before that was filled in (''). */
  private async owners(businessId: string): Promise<string[]> {
    return businessId ? [businessId] : [(await this.businessService.getOrCreateDefaultBusiness()).id, ''];
  }

  async findAll(
    businessId: string,
    opts: { unreadOnly?: boolean; limit?: number; offset?: number; numbers?: string[] | null } = {},
  ): Promise<Notification[]> {
    const qb = this.repo.createQueryBuilder('n').where('n.businessId IN (:...owners)', {
      owners: await this.owners(businessId),
    });

    onlyNumbers(qb, 'n.data', opts.numbers);
    if (opts.unreadOnly) qb.andWhere('n.read = :read', { read: false });

    qb.orderBy('n.createdAt', 'DESC');
    qb.take(opts.limit ?? 50);
    if (opts.offset) qb.skip(opts.offset);

    return qb.getMany();
  }

  async getUnreadCount(businessId: string, numbers?: string[] | null): Promise<number> {
    const qb = this.repo
      .createQueryBuilder('n')
      .where('n.businessId IN (:...owners) AND n.read = :read', { owners: await this.owners(businessId), read: false });
    onlyNumbers(qb, 'n.data', numbers);
    return qb.getCount();
  }

  private async findOwn(id: string, businessId: string, numbers?: string[] | null): Promise<Notification> {
    const notif = await this.repo.findOne({ where: { id } });
    if (!notif) throw new NotFoundException('Notification not found');
    const number = notif.data?.sessionId;
    if (
      !(await this.owners(businessId)).includes(notif.businessId) ||
      (typeof number === 'string' && !sessionScopeVisible(numbers, number))
    )
      throw new ForbiddenException('Not authorized');
    return notif;
  }

  async markAsRead(id: string, businessId: string, numbers?: string[] | null): Promise<Notification> {
    const notif = await this.findOwn(id, businessId, numbers);
    notif.read = true;
    notif.readAt = new Date();
    return this.repo.save(notif);
  }

  async markAllRead(businessId: string, numbers?: string[] | null): Promise<void> {
    const qb = this.repo
      .createQueryBuilder()
      .update(Notification)
      .set({ read: true, readAt: new Date() })
      .where('businessId IN (:...owners) AND read = :read', { owners: await this.owners(businessId), read: false });
    onlyNumbers(qb, 'data', numbers);
    await qb.execute();
  }

  async create(businessId: string, dto: CreateNotificationDto): Promise<Notification> {
    const notif = this.repo.create({
      businessId: (await this.owners(businessId))[0],
      type: dto.type,
      title: dto.title,
      message: dto.message ?? null,
      data: dto.data ?? null,
      recipientId: dto.recipientId ?? null,
    });
    return this.repo.save(notif);
  }

  async notify(
    businessId: string,
    type: NotificationType,
    title: string,
    message?: string,
    data?: Record<string, unknown>,
  ): Promise<Notification> {
    this.logger.log(`Notification [${type}]: ${title}`);
    return this.create(businessId, { type, title, message, data });
  }

  async delete(id: string, businessId: string, numbers?: string[] | null): Promise<void> {
    await this.repo.remove(await this.findOwn(id, businessId, numbers));
  }

  async deleteAll(businessId: string, numbers?: string[] | null): Promise<void> {
    const qb = this.repo
      .createQueryBuilder()
      .delete()
      .where('businessId IN (:...owners)', { owners: await this.owners(businessId) });
    onlyNumbers(qb, 'data', numbers);
    await qb.execute();
  }
}
