import { plainToInstance, Type } from 'class-transformer';
import {
  IsString,
  MaxLength,
  IsOptional,
  ValidateNested,
  validateSync,
} from 'class-validator';
import type { HospitalInput } from '@medcore/types';
import { invalidRequest } from '../auth/http-policy';
import { hospitalInput } from './hospital-policy';

class AddressDto {
  @IsString() @MaxLength(200) line1!: string;
  @IsOptional() @IsString() @MaxLength(200) line2?: string;
  @IsString() @MaxLength(100) city!: string;
  @IsString() @MaxLength(100) state!: string;
  @IsString() @MaxLength(20) postalCode!: string;
  @IsString() @MaxLength(100) country!: string;
}
class HospitalDto {
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @ValidateNested() @Type(() => AddressDto) address?: AddressDto;
}
export function hospitalDto(value: unknown, partial: false): HospitalInput;
export function hospitalDto(
  value: unknown,
  partial: true,
): Partial<HospitalInput>;
export function hospitalDto(
  value: unknown,
  partial: boolean,
): Partial<HospitalInput> {
  // Reject foreign keys, non-plain objects, empty or incomplete addresses before transformation.
  const input = partial
    ? hospitalInput(value, true)
    : hospitalInput(value, false);
  if (
    !input ||
    validateSync(
      plainToInstance(HospitalDto, input, { enableImplicitConversion: false }),
      {
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
        validationError: { target: false, value: false },
      },
    ).length
  )
    invalidRequest();
  return input;
}
