import { localDeliveryAvailable } from '../auth/local-delivery';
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
import { hashPassword } from '../auth/password';
import type { AuditContext } from '../auth/auth-audit';
import type {
  AuthTransaction,
  ChallengeDelivery,
} from '../auth/account-challenges';
import { staffInput, staffQuery, staffUpdate } from './staff-policy';
import { listStaff, provisionStaff, updateStaff } from './staff-service';

@Controller('staff')
export class StaffController {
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
  private dependencies(context: AuditContext) {
    return {
      hashPassword,
      issueInvitation: (tx: AuthTransaction, id: string) =>
        this.runtime.accounts.challenges(context, tx).issueStaffInvitation(id),
      ensureDelivery: () => {
        if (!localDeliveryAvailable(this.runtime.config))
          throw new AuthHttpError(
            503,
            'ONLINE_SERVICE_REQUIRED',
            'Online invitation delivery is not configured.',
          );
        this.runtime.delivery.ensureAvailable();
      },
    };
  }
  private async deliver(delivery: ChallengeDelivery | null) {
    if (!delivery) return;
    try {
      await this.runtime.delivery.send(delivery);
    } catch {
      throw new AuthHttpError(
        503,
        'INVITATION_DELIVERY_UNAVAILABLE',
        'Account saved, but invitation delivery could not be confirmed. Refresh details before retrying.',
      );
    }
  }
  @Get()
  @Roles('GET /staff')
  async list(@Query() raw: unknown, @Req() req: AuthRequest) {
    const query = staffQuery(raw);
    if (!query) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /staff',
      (tx, actor) => listStaff(tx, actor, query),
    );
  }
  @Post()
  @Roles('POST /staff')
  async create(@Body() raw: unknown, @Req() req: AuthRequest) {
    const input = staffInput(raw),
      context = this.context(req);
    if (!input) invalidRequest();
    const result = await authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'POST /staff',
      (tx, actor) =>
        provisionStaff(tx, actor, input, context, this.dependencies(context)),
    );
    await this.deliver(result.delivery);
    return ok(result.user);
  }
  @Patch(':id')
  @Roles('PATCH /staff/:id')
  async edit(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const input = staffUpdate(raw),
      context = this.context(req);
    if (!isAuthId(id) || !input) invalidRequest();
    const result = await authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'PATCH /staff/:id',
      (tx, actor) =>
        updateStaff(tx, actor, id, input, context, this.dependencies(context)),
    );
    await this.deliver(result.delivery);
    return ok(result.user);
  }
}
