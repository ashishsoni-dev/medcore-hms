import { Body, Controller, Get, Post, Param, Query, Req } from '@nestjs/common';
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
  admissionInput,
  candidateQuery,
  dischargeInput,
  stayQuery,
} from './admission-policy';
import {
  admit,
  discharge,
  listStays,
  lookupAdmission,
} from './admission-service';
@Controller('bed-allocations')
export class AdmissionsController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Get()
  @Roles('GET /bed-allocations')
  list(@Query() raw: unknown, @Req() req: AuthRequest) {
    const q = stayQuery(raw);
    if (!q) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /bed-allocations',
      (tx, actor) => listStays(tx, actor, q),
    );
  }
  @Get('admission-candidate')
  @Roles('GET /bed-allocations/admission-candidate')
  async candidate(@Query() raw: unknown, @Req() req: AuthRequest) {
    const q = candidateQuery(raw);
    if (!q) invalidRequest();
    return ok(
      await authorizedResource(
        this.runtime.accounts,
        bearer(req.headers),
        'GET /bed-allocations/admission-candidate',
        (tx, actor) => lookupAdmission(tx, actor, q),
      ),
    );
  }
  @Post()
  @Roles('POST /bed-allocations')
  async create(@Body() raw: unknown, @Req() req: AuthRequest) {
    const input = admissionInput(raw);
    if (!input) invalidRequest();
    const context = req.authContext;
    if (!context)
      throw new AuthHttpError(
        503,
        'SERVICE_UNAVAILABLE',
        'Request context unavailable.',
      );
    return ok(
      await authorizedResource(
        this.runtime.accounts,
        bearer(req.headers),
        'POST /bed-allocations',
        (tx, actor) => admit(tx, actor, input, context),
      ),
    );
  }
  @Post(':id/discharge')
  @Roles('POST /bed-allocations/:id/discharge')
  async close(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    if (!isAuthId(id) || !dischargeInput(raw)) invalidRequest();
    const context = req.authContext;
    if (!context)
      throw new AuthHttpError(
        503,
        'SERVICE_UNAVAILABLE',
        'Request context unavailable.',
      );
    return ok(
      await authorizedResource(
        this.runtime.accounts,
        bearer(req.headers),
        'POST /bed-allocations/:id/discharge',
        (tx, actor) => discharge(tx, actor, id, context),
      ),
    );
  }
}
