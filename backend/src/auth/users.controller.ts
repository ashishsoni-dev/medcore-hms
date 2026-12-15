import { Controller, Get, Param, Req } from '@nestjs/common';
import { AuthRuntime } from './auth-runtime';
import { Roles } from './roles.guard';
import {
  AuthHttpError,
  bearer,
  invalidRequest,
  ok,
  type AuthRequest,
} from './http-policy';
import { isAuthId } from './auth-secrets';
import { authorizedResource } from './authorized-resource';
import { readUser } from './user-directory';

@Controller('users')
export class UsersController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Get(':id')
  @Roles('GET /users/:id')
  async get(@Param('id') id: string, @Req() req: AuthRequest) {
    if (!isAuthId(id)) invalidRequest();
    const result = await authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /users/:id',
      (tx, actor) => readUser(tx, actor, id),
    );
    if (!result)
      throw new AuthHttpError(404, 'NOT_FOUND', 'Resource not found.');
    return ok(result);
  }
}
