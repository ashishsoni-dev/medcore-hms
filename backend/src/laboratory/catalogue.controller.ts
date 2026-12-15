import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { AuthRuntime } from '../auth/auth-runtime';
import { authorizedResource } from '../auth/authorized-resource';
import { AuthHttpError, bearer, ok, type AuthRequest } from '../auth/http-policy';
import { Roles } from '../auth/roles.guard';
import { createLabTest, listLabTests, updateLabTest } from './catalogue-service';

function context(req: AuthRequest) {
  if (!req.authContext) throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Request context unavailable.');
  return req.authContext;
}
@Controller('lab-tests')
export class LabCatalogueController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Get()
  @Roles('GET /lab-tests')
  list(@Query() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'GET /lab-tests', (tx, actor) => listLabTests(tx, actor, raw));
  }
  @Post()
  @Roles('POST /lab-tests')
  create(@Body() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'POST /lab-tests', async (tx, actor) => ok(await createLabTest(tx, actor, raw, context(req))));
  }
  @Patch(':id')
  @Roles('PATCH /lab-tests/:id')
  update(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'PATCH /lab-tests/:id', async (tx, actor) => ok(await updateLabTest(tx, actor, id, raw, context(req))));
  }
}
