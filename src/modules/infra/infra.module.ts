import { Module, DynamicModule, Type } from '@nestjs/common';
import { InfraController } from './infra.controller';
import { DbSwitchController } from './db-switch.controller';
import { DbSwitchService } from './db-switch.service';
import { DbSwitchWriteGuard } from './db-switch-write.guard';
import { APP_GUARD } from '@nestjs/core';
import { EngineModule } from '../../engine/engine.module';
import { DockerModule } from '../docker';
import { SessionModule } from '../session/session.module';

// Only import QueueModule if explicitly enabled to avoid Redis connection errors. It registers and
// exports the webhook queue, which the controller injects (@Optional) to report live job counts.
const queueModules: Array<Type | DynamicModule> = [];
if (process.env.QUEUE_ENABLED === 'true') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const queueModule = require('../queue/queue.module') as { QueueModule: Type };
  queueModules.push(queueModule.QueueModule);
}

@Module({
  // SessionModule gives the controller the live-engine registry for the import pre-flight orphan
  // check. Its own imports (WebhookModule, StatusStoreModule) never point back here — no cycle.
  imports: [EngineModule, DockerModule, SessionModule, ...queueModules],
  controllers: [InfraController, DbSwitchController],
  providers: [DbSwitchService, { provide: APP_GUARD, useClass: DbSwitchWriteGuard }],
})
export class InfraModule {}
