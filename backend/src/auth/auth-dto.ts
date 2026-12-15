import { plainToInstance, type ClassConstructor } from 'class-transformer';
import {
  IsString,
  IsBoolean,
  IsOptional,
  IsIn,
  MaxLength,
  validateSync,
} from 'class-validator';
import { invalidRequest } from './http-policy';

class LoginDto {
  @IsString() @MaxLength(254) email!: string;
  @IsString() @MaxLength(72) password!: string;
}
class RegisterDto extends LoginDto {
  @IsString() @MaxLength(120) name!: string;
  @IsString() @MaxLength(36) hospitalId!: string;
  @IsOptional() @IsString() @MaxLength(25) phone?: string;
  @IsString() @MaxLength(10) dateOfBirth!: string;
  @IsIn(['female', 'male', 'other', 'unknown']) sex!: string;
  @IsBoolean() consent!: boolean;
}
class ForgotDto {
  @IsString() @MaxLength(254) email!: string;
}
class ResetDto {
  @IsString() @MaxLength(80) token!: string;
  @IsString() @MaxLength(72) password!: string;
}
class VerifyDto {
  @IsIn(['verify']) action!: 'verify';
  @IsString() @MaxLength(36) challengeId!: string;
  @IsString() @MaxLength(6) otp!: string;
}
class ResendDto {
  @IsIn(['resend']) action!: 'resend';
  @IsString() @MaxLength(36) challengeId!: string;
}
class PhoneDto {
  @IsIn(['request']) action!: 'request';
  @IsString() @MaxLength(25) phone!: string;
}
function object(value: unknown): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).some((k) =>
      ['__proto__', 'constructor', 'prototype'].includes(k),
    )
  )
    invalidRequest();
  return value as Record<string, unknown>;
}
function dto<T extends object>(cls: ClassConstructor<T>, value: unknown): T {
  const raw = object(value);
  const transformed = plainToInstance(cls, raw, {
    enableImplicitConversion: false,
  });
  // class-transformer can omit reserved keys; reject extras before conversion as well.
  if (
    Object.keys(raw).some(
      (k) => !Object.prototype.hasOwnProperty.call(transformed, k),
    ) ||
    validateSync(transformed, {
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
      validationError: { target: false, value: false },
    }).length
  )
    invalidRequest();
  return transformed;
}
export const loginDto = (v: unknown) => dto(LoginDto, v);
export const registerDto = (v: unknown) => dto(RegisterDto, v);
export const forgotDto = (v: unknown) => dto(ForgotDto, v);
export const resetDto = (v: unknown) => dto(ResetDto, v);
export function verificationDto(
  v: unknown,
  phone: false,
): VerifyDto | ResendDto;
export function verificationDto(
  v: unknown,
  phone: true,
): VerifyDto | ResendDto | PhoneDto;
export function verificationDto(v: unknown, phone: boolean) {
  const action = object(v).action;
  if (action === 'verify') return dto(VerifyDto, v);
  if (action === 'resend') return dto(ResendDto, v);
  if (phone && action === 'request') return dto(PhoneDto, v);
  return invalidRequest();
}
export function emptyDto(v: unknown): void {
  if (v !== undefined && Object.keys(object(v)).length) invalidRequest();
}
