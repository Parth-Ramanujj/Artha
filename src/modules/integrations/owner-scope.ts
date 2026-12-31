import type { EntityManager } from 'typeorm';
import { Business } from '../business/entities/business.entity';

/**
 * The business ids whose rows a caller may use. Rows saved without a real business ('' or 'default' —
 * e.g. a Google sign-in made with the super admin key, which has no business) belong to the platform
 * owner. Only the owner's own workspace (no business, 'default', or the Default workspace) gets them;
 * a customer business gets only its own rows.
 */
export async function readableBusinessIds(manager: EntityManager, businessId: string | null | undefined) {
  const own = businessId || 'default';
  const owner = await manager.findOne(Business, { where: { slug: 'default' }, select: { id: true } });
  if (own === 'default') {
    return owner?.id ? [owner.id, 'default', ''] : ['default', ''];
  }
  return owner?.id === own ? [own, 'default', ''] : [own];
}
