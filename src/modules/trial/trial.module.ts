import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { TrialController } from './trial.controller';
import { TrialService } from './trial.service';

/** AuthModule and BusinessModule are @Global, so their services are available without importing them. */
@Module({ imports: [AuditModule], controllers: [TrialController], providers: [TrialService] })
export class TrialModule {}
