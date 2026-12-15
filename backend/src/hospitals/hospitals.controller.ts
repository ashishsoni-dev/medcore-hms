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
import { hospitalQuery, statusInput } from './hospital-policy';
import { hospitalDto } from './hospital-dto';
import { administratorPage } from './admin-policy';
import { adminUpdateDto, provisionDto } from './admin-dto';
import {
  listHospitalAdmins,
  provisionHospitalAdmin,
  updateHospitalAdmin,
} from './admin-service';
import { hashPassword } from '../auth/password';
import type { AuditContext } from '../auth/auth-audit';
import type {
  AuthTransaction,
  ChallengeDelivery,
} from '../auth/account-challenges';
import {
  changeHospitalStatus,
  createHospital,
  editHospital,
  getHospital,
  listHospitals,
} from './hospital-service';

@Controller('hospitals')
export class HospitalsController {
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
  private adminDependencies(context: AuditContext) {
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
  private async deliverInvitation(delivery: ChallengeDelivery | null) {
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
  @Roles('GET /hospitals')
  async list(@Query() raw: unknown, @Req() req: AuthRequest) {
    const query = hospitalQuery(raw);
    if (!query) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /hospitals',
      (tx, actor) => listHospitals(tx, actor, query),
    );
  }
  @Post()
  @Roles('POST /hospitals')
  async create(@Body() raw: unknown, @Req() req: AuthRequest) {
    const input = hospitalDto(raw, false),
      context = this.context(req);
    return ok(
      await authorizedResource(
        this.runtime.accounts,
        bearer(req.headers),
        'POST /hospitals',
        (tx, actor) => createHospital(tx, actor, input, context),
      ),
    );
  }
  @Get(':id')
  @Roles('GET /hospitals/:id')
  async detail(
    @Param('id') id: string,
    @Query() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const page = administratorPage(raw);
    if (!isAuthId(id) || page === null) invalidRequest();
    return ok(
      await authorizedResource(
        this.runtime.accounts,
        bearer(req.headers),
        'GET /hospitals/:id',
        async (tx, actor) => {
          const hospital = await getHospital(tx, actor, id);
          return page === undefined
            ? hospital
            : {
                ...hospital,
                administrators: await listHospitalAdmins(tx, actor, id, page),
              };
        },
      ),
    );
  }
  @Post(':id/admins')
  @Roles('POST /hospitals/:id/admins')
  async provisionAdmin(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    if (!isAuthId(id)) invalidRequest();
    const input = provisionDto(raw),
      context = this.context(req);
    const result = await authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'POST /hospitals/:id/admins',
      (tx, actor) =>
        provisionHospitalAdmin(
          tx,
          actor,
          id,
          input,
          context,
          this.adminDependencies(context),
        ),
    );
    await this.deliverInvitation(result.delivery);
    return ok(result.user);
  }
  @Patch(':id/admins/:adminId')
  @Roles('PATCH /hospitals/:id/admins/:adminId')
  async updateAdmin(
    @Param('id') id: string,
    @Param('adminId') adminId: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    if (!isAuthId(id) || !isAuthId(adminId)) invalidRequest();
    const input = adminUpdateDto(raw),
      context = this.context(req);
    const result = await authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'PATCH /hospitals/:id/admins/:adminId',
      (tx, actor) =>
        updateHospitalAdmin(
          tx,
          actor,
          id,
          adminId,
          input,
          context,
          this.adminDependencies(context),
        ),
    );
    await this.deliverInvitation(result.delivery);
    return ok(result.user);
  }
  @Patch(':id')
  @Roles('PATCH /hospitals/:id')
  async edit(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    if (!isAuthId(id)) invalidRequest();
    const input = hospitalDto(raw, true),
      context = this.context(req);
    return ok(
      await authorizedResource(
        this.runtime.accounts,
        bearer(req.headers),
        'PATCH /hospitals/:id',
        (tx, actor) => editHospital(tx, actor, id, input, context),
      ),
    );
  }
  @Patch(':id/status')
  @Roles('PATCH /hospitals/:id/status')
  async status(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const status = statusInput(raw);
    if (!isAuthId(id) || !status) invalidRequest();
    const context = this.context(req);
    return ok(
      await authorizedResource(
        this.runtime.accounts,
        bearer(req.headers),
        'PATCH /hospitals/:id/status',
        (tx, actor) => changeHospitalStatus(tx, actor, id, status, context),
      ),
    );
  }
}
