import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiWorkforceSetting } from './ai-workforce-setting.entity';
import { AiWorkforceController } from './ai-workforce.controller';

@Module({
  imports: [TypeOrmModule.forFeature([AiWorkforceSetting], 'data')],
  controllers: [AiWorkforceController],
})
export class AiWorkforceModule {}
