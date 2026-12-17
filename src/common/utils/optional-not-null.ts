import { ValidateIf } from 'class-validator';

/** For a field that may be left out but not set to null: `@IsOptional()` lets null through to a NOT NULL column. */
export const OptionalNotNull = (): PropertyDecorator => ValidateIf((_, value) => value !== undefined);
