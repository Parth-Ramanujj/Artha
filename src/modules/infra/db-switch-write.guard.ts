import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DbSwitchService } from './db-switch.service';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Pauses API changes while the database is being copied to Supabase, so none are lost (DB-01). */
@Injectable()
export class DbSwitchWriteGuard implements CanActivate {
  constructor(private readonly dbSwitch: DbSwitchService) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http' || !this.dbSwitch.blocksWrites()) return true;
    const method = (context.switchToHttp().getRequest<{ method?: string }>().method ?? 'GET').toUpperCase();
    if (READS.has(method)) return true;
    throw new ServiceUnavailableException(
      'The database is being moved. Changes are paused for a few minutes; try again shortly.',
    );
  }
}
