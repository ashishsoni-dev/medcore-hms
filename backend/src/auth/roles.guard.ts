import {
  Injectable,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { AuthRuntime } from './auth-runtime';
import { JwtPassport } from './jwt-passport';
import { AuthHttpError, unauthorized } from './http-policy';
import { knownPermission, permits } from './rbac-policy';

const ACCESS_METADATA = 'medcore:route-access';
type Access = { kind: 'flow' } | { kind: 'role'; permission: string };
/** Explicit exception for reviewed non-role flows (public, refresh, challenge, provider, logout).
 * Their controller-level proof checks still apply. Never use for resource endpoints. */
export const AuthFlow = () =>
  SetMetadata(ACCESS_METADATA, { kind: 'flow' } satisfies Access);
/** A stable method/path grant from the approved matrix; never derive it from URL input. */
export function Roles(permission: string) {
  if (!knownPermission(permission)) throw new Error('Unknown route permission');
  return SetMetadata(ACCESS_METADATA, {
    kind: 'role',
    permission,
  } satisfies Access);
}

@Injectable()
export class RolesGuard implements CanActivate {
  private readonly jwt: JwtPassport;
  constructor(
    runtime: AuthRuntime,
    private readonly reflector: Reflector,
  ) {
    this.jwt = new JwtPassport(runtime.accounts);
  }
  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Handler metadata only: a newly added handler without an explicit policy is denied.
    const access = this.reflector.get<Access | undefined>(
      ACCESS_METADATA,
      context.getHandler(),
    );
    if (access?.kind === 'flow') return true;
    if (access?.kind !== 'role' || !knownPermission(access.permission))
      throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
    const http = context.switchToHttp();
    const profile = await this.jwt.verify(
      http.getRequest<Request>(),
      http.getResponse<Response>(),
    );
    if (!profile) unauthorized();
    if (!permits(profile, access.permission))
      throw new AuthHttpError(403, 'FORBIDDEN', 'Access denied.');
    return true;
  }
}
