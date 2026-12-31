import { Module } from '@nestjs/common';
import { UsernameLookupController } from './username-lookup.controller';
import { UsernameLookupService } from './username-lookup.service';

@Module({
  controllers: [UsernameLookupController],
  providers: [UsernameLookupService],
})
export class UsernameLookupModule {}
