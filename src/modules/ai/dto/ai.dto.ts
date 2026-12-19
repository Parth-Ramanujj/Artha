import {
  IsString,
  IsOptional,
  IsIn,
  IsNumber,
  IsInt,
  IsBoolean,
  IsArray,
  Matches,
  MaxLength,
  Min,
  Max,
} from 'class-validator';
import { AiProvider } from '../entities/ai-config.entity';
import { OptionalNotNull } from '../../../common/utils/optional-not-null';
import { ToStrictBoolean, ToStrictNumber } from '../../../common/utils/strict-boolean';

export class UpdateAiConfigDto {
  @OptionalNotNull()
  @ToStrictBoolean()
  @IsBoolean()
  enabled?: boolean;

  @OptionalNotNull()
  @IsIn([AiProvider.GROQ, AiProvider.CUSTOM])
  provider?: AiProvider;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  model?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  apiEndpoint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  systemPrompt?: string;

  @IsOptional()
  @ToStrictNumber()
  @IsNumber()
  @Min(0)
  @Max(1.5)
  temperature?: number;

  @OptionalNotNull()
  @IsInt()
  @Min(100)
  @Max(16000)
  maxTokens?: number;

  @OptionalNotNull()
  @IsInt()
  @Min(1)
  @Max(50)
  maxContextMessages?: number;

  @OptionalNotNull()
  @ToStrictBoolean()
  @IsBoolean()
  useKnowledgeBase?: boolean;

  @OptionalNotNull()
  @ToStrictBoolean()
  @IsBoolean()
  autoHandoff?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  handoffKeywords?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  fallbackMessage?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  sessionScopes?: string[];
}

export class CreateKnowledgeDocumentDto {
  @IsString()
  @Matches(/\S/, { message: 'title must not be blank' })
  @MaxLength(200)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  fileType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  type?: string;

  @IsString()
  @Matches(/\S/, { message: 'content must not be blank' })
  content: string;
}

export class UpdateKnowledgeDocumentDto {
  @OptionalNotNull()
  @IsString()
  @Matches(/\S/, { message: 'title must not be blank' })
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  fileType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  type?: string;

  @OptionalNotNull()
  @IsString()
  @Matches(/\S/, { message: 'content must not be blank' })
  content?: string;
}

export class AiChatRequestDto {
  @IsString()
  @MaxLength(10000)
  message: string;

  @IsOptional()
  @IsString()
  sessionId?: string;

  @IsOptional()
  @IsString()
  chatId?: string;

  @IsOptional()
  @IsArray()
  conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
}
