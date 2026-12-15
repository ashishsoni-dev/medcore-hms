import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { AuthRuntime } from '../auth/auth-runtime';
import { Roles } from '../auth/roles.guard';
import { authorizedResource } from '../auth/authorized-resource';
import {
  AuthHttpError,
  bearer,
  invalidRequest,
  ok,
  type AuthRequest,
} from '../auth/http-policy';
import { isAuthId } from '../auth/auth-secrets';
import {
  bookableDepartmentQuery,
  bookableDepartments,
} from '../availability/slot-service';
import { departmentInput, departmentQuery } from './department-policy';
import {
  createDepartment,
  listDepartments,
  updateDepartment,
} from './department-service';

@Controller()
export class DepartmentsController {
  constructor(private readonly runtime: AuthRuntime) {}
  private context(req: AuthRequest) {
    if (!req.authContext)
      throw new AuthHttpError(
        503,
        'SERVICE_UNAVAILABLE',
        'Request context unavailable.',
      );
    return req.authContext;
  }
  @Get('departments/bookable')
  @Roles('GET /departments/bookable')
  async bookable(@Query() raw: unknown, @Req() req: AuthRequest) {
    const query = bookableDepartmentQuery(raw);
    if (!query) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /departments/bookable',
      (tx, actor) => bookableDepartments(tx, actor, query),
    );
  }
  @Get('hospitals/:id/departments')
  @Roles('GET /hospitals/:id/departments')
  async list(
    @Param('id') id: string,
    @Query() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const query = departmentQuery(raw);
    if (!isAuthId(id) || !query) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /hospitals/:id/departments',
      (tx, actor) => listDepartments(tx, actor, id, query),
    );
  }
  @Post('hospitals/:id/departments')
  @Roles('POST /hospitals/:id/departments')
  async create(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const input = departmentInput(raw, false);
    if (!isAuthId(id) || !input) invalidRequest();
    const context = this.context(req);
    return ok(
      await authorizedResource(
        this.runtime.accounts,
        bearer(req.headers),
        'POST /hospitals/:id/departments',
        (tx, actor) => createDepartment(tx, actor, id, input, context),
      ),
    );
  }
  @Patch('departments/:id')
  @Roles('PATCH /departments/:id')
  async edit(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const input = departmentInput(raw, true);
    if (!isAuthId(id) || !input) invalidRequest();
    const context = this.context(req);
    return ok(
      await authorizedResource(
        this.runtime.accounts,
        bearer(req.headers),
        'PATCH /departments/:id',
        (tx, actor) => updateDepartment(tx, actor, id, input, context),
      ),
    );
  }
}
