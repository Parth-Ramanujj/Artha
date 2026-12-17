import { IsString, IsNotEmpty, IsOptional, IsDateString, IsIn, MaxLength, IsUUID } from 'class-validator';
import { OptionalNotNull } from '../../../common/utils/optional-not-null';
import { ReminderStatus } from '../entities/reminder.entity';

export class CreateReminderDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @IsDateString()
  dueAt: string;

  @IsOptional()
  @IsUUID()
  dealId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  assignedTo?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpdateReminderDto {
  @OptionalNotNull()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @OptionalNotNull()
  @IsDateString()
  dueAt?: string;

  @OptionalNotNull()
  @IsString()
  @MaxLength(100)
  assignedTo?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @OptionalNotNull()
  @IsIn([ReminderStatus.OPEN, ReminderStatus.DONE])
  status?: ReminderStatus;
}
