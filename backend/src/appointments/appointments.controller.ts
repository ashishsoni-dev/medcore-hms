import {
  Body,
  Controller,
  Delete,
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
  appointmentQuery,
  bookingInput,
  emergencyBookingInput,
  appointmentMutation,
  mutationPermissions,
  type AppointmentMutation,
} from './appointment-policy';
import {
  bookAppointment,
  bookEmergency,
  listAppointments,
} from './appointment-service';
import {
  manageAppointment,
  readAppointmentDetail,
} from './appointment-management';
@Controller('appointments')
export class AppointmentsController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Get()
  @Roles('GET /appointments')
  async list(@Query() raw: unknown, @Req() req: AuthRequest) {
    const query = appointmentQuery(raw);
    if (!query) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /appointments',
      (tx, actor) => listAppointments(tx, actor, query),
    );
  }
  @Get(':id')
  @Roles('GET /appointments/:id')
  async detail(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() req: AuthRequest,
  ) {
    if (
      !isAuthId(id) ||
      !query ||
      typeof query !== 'object' ||
      Object.keys(query).length
    )
      invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /appointments/:id',
      async (tx, actor) => ok(await readAppointmentDetail(tx, actor, id)),
    );
  }
  @Post()
  @Roles('POST /appointments')
  async create(@Body() raw: unknown, @Req() req: AuthRequest) {
    const input = bookingInput(raw),
      context = req.authContext;
    if (!input) invalidRequest();
    if (!context)
      throw new AuthHttpError(
        503,
        'SERVICE_UNAVAILABLE',
        'Request context unavailable.',
      );
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'POST /appointments',
      async (tx, actor) => ok(await bookAppointment(tx, actor, input, context)),
    );
  }
  @Post('emergency')
  @Roles('POST /appointments/emergency')
  async emergency(@Body() raw: unknown, @Req() req: AuthRequest) {
    const input = emergencyBookingInput(raw),
      context = req.authContext;
    if (!input) invalidRequest();
    if (!context)
      throw new AuthHttpError(
        503,
        'SERVICE_UNAVAILABLE',
        'Request context unavailable.',
      );
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'POST /appointments/emergency',
      async (tx, actor) =>
        ok(
          await bookEmergency(
            tx,
            actor,
            input,
            context,
            this.runtime.clinicalKey,
          ),
        ),
    );
  }
  private async change(
    kind: AppointmentMutation['kind'],
    id: string,
    raw: unknown,
    req: AuthRequest,
  ) {
    const input = appointmentMutation(kind, raw),
      context = req.authContext;
    if (!isAuthId(id) || !input) invalidRequest();
    if (!context)
      throw new AuthHttpError(
        503,
        'SERVICE_UNAVAILABLE',
        'Request context unavailable.',
      );
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      mutationPermissions[kind],
      async (tx, actor) =>
        ok(await manageAppointment(tx, actor, id, input, context)),
    );
  }
  @Patch(':id/reschedule')
  @Roles('PATCH /appointments/:id/reschedule')
  reschedule(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.change('reschedule', id, raw, req);
  }
  @Patch(':id/status')
  @Roles('PATCH /appointments/:id/status')
  status(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.change('status', id, raw, req);
  }
  @Post(':id/cancel')
  @Roles('POST /appointments/:id/cancel')
  cancel(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.change('cancel', id, raw, req);
  }
  @Delete(':id')
  @Roles('DELETE /appointments/:id')
  archive(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.change('archive', id, raw, req);
  }
}
