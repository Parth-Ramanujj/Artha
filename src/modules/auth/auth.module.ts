import { Module, Global } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { APP_GUARD } from '@nestjs/core';
import { ApiKey } from './entities/api-key.entity';
import { UserAccount } from './entities/user-account.entity';
import { AccountsService } from './accounts/accounts.service';
import { AccountsController } from './accounts/accounts.controller';
import { Session } from '../session/entities/session.entity';
import { Business } from '../business/entities/business.entity';
import { AuthService } from './auth.service';
import { ApiKeyUsageTracker } from './api-key-usage-tracker.service';
import { CredentialsExportService } from './credentials-export.service';
import { CredentialsImportService } from './credentials-import.service';
import { AuthController } from './auth.controller';
import { AuthValidateController } from './auth-validate.controller';
import { ApiKeyGuard } from './guards/api-key.guard';
import { BusinessScopeGuard } from './guards/business-scope.guard';
import { ProxyAwareThrottlerGuard } from '../../common/security/proxy-aware-throttler.guard';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([ApiKey, UserAccount], 'main'),
    TypeOrmModule.forFeature([Session, Business], 'data'),
  ],
  controllers: [AuthController, AuthValidateController, AccountsController],
  providers: [
    AuthService,
    AccountsService,
    ApiKeyUsageTracker,
    CredentialsExportService,
    CredentialsImportService,
    {
      provide: APP_GUARD,
      useClass: ProxyAwareThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: ApiKeyGuard,
    },
    {
      provide: APP_GUARD,
      useClass: BusinessScopeGuard,
    },
  ],
  exports: [AuthService, CredentialsExportService],
})
export class AuthModule {}
