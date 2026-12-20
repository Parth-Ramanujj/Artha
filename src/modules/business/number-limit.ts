import { ForbiddenException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { Session } from '../session/entities/session.entity';
import { Business } from './entities/business.entity';

/** Plans a business may be on (FUNC-05). 'free' is what a business gets when none is chosen. */
export const PLANS = ['free', 'starter', 'growth', 'enterprise'] as const;

/**
 * Refuses a new WhatsApp number once a business has its plan's "max sessions" (FUNC-05). Numbers it
 * already has are left alone. No limit set, or the owner's Default business: no limit.
 * shortcut: two numbers created at the same instant can pass together; add a lock if that matters.
 */
export async function assertNumberLimit(data: DataSource, businessId: string): Promise<void> {
  const business = await data
    .getRepository(Business)
    .findOne({ where: { id: businessId }, select: { id: true, slug: true, settings: true } });
  const max = Number(business?.settings?.maxSessions);
  if (!business || business.slug === 'default' || !Number.isInteger(max) || max < 1) return;
  const used = await data.getRepository(Session).count({ where: { businessId } });
  if (used >= max) {
    throw new ForbiddenException(
      `This business's plan allows ${max} WhatsApp number${max === 1 ? '' : 's'}, and it has ${used}. Raise the limit on the Businesses page.`,
    );
  }
}
