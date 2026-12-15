import { plainToInstance } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
  validateSync,
} from 'class-validator';
import { invalidRequest } from '../auth/http-policy';
import { adminUpdateInput, provisionInput } from './admin-policy';

class ProvisionDto {
  @IsString() @MaxLength(120) name!: string;
  @IsString() @MaxLength(254) email!: string;
  @IsOptional() @IsString() @MaxLength(25) phone?: string;
}
class UpdateDto {
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(25) phone?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}
const options = {
  whitelist: true,
  forbidNonWhitelisted: true,
  forbidUnknownValues: true,
  validationError: { target: false, value: false },
};
export function provisionDto(raw: unknown) {
  const input = provisionInput(raw);
  if (
    !input ||
    validateSync(
      plainToInstance(ProvisionDto, input, { enableImplicitConversion: false }),
      options,
    ).length
  )
    invalidRequest();
  return input;
}
export function adminUpdateDto(raw: unknown) {
  const input = adminUpdateInput(raw);
  if (
    !input ||
    validateSync(
      plainToInstance(UpdateDto, input, { enableImplicitConversion: false }),
      options,
    ).length
  )
    invalidRequest();
  return input;
}
