import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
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
import { doctorInput, doctorQuery, doctorUpdate } from './doctor-policy';
import { listDoctors, createDoctor, updateDoctor } from './doctor-service';

import { slotQuery } from '../availability/slot-policy';
import { getBookableSlots } from '../availability/slot-service';
import { scheduleInput } from '../availability/availability-policy';
import {
  getSchedule,
  saveSchedule,
} from '../availability/availability-service';

@Controller('doctors')
export class DoctorsController {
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
  @Get()
  @Roles('GET /doctors')
  async list(@Query() raw: unknown, @Req() req: AuthRequest) {
    const query = doctorQuery(raw);
    if (!query) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /doctors',
      (tx, actor) => listDoctors(tx, actor, query),
    );
  }
  @Get(':id/slots')
  @Roles('GET /doctors/:id/slots')
  async slots(
    @Param('id') id: string,
    @Query() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const query = slotQuery(raw),
      context = this.context(req);
    if (!isAuthId(id) || !query) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /doctors/:id/slots',
      async (tx, actor) =>
        ok(
          await getBookableSlots(
            tx,
            actor,
            id,
            query,
            this.runtime.redis,
            this.runtime.config.challengeSecret,
            context,
          ),
        ),
    );
  }
  @Get(':id/availability')
  @Roles('GET /doctors/:id/availability')
  async availability(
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
      'GET /doctors/:id/availability',
      async (tx, actor) => ok(await getSchedule(tx, actor, id)),
    );
  }
  @Put(':id/availability')
  @Roles('PUT /doctors/:id/availability')
  async replaceAvailability(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const input = scheduleInput(raw),
      context = this.context(req);
    if (!isAuthId(id) || !input) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'PUT /doctors/:id/availability',
      async (tx, actor) =>
        ok(await saveSchedule(tx, actor, id, input, context)),
    );
  }
  @Post()
  @Roles('POST /doctors')
  async create(@Body() raw: unknown, @Req() req: AuthRequest) {
    const input = doctorInput(raw),
      context = this.context(req);
    if (!input) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'POST /doctors',
      async (tx, actor) => ok(await createDoctor(tx, actor, input, context)),
    );
  }
  @Patch(':id')
  @Roles('PATCH /doctors/:id')
  async edit(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const input = doctorUpdate(raw),
      context = this.context(req);
    if (!isAuthId(id) || !input) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'PATCH /doctors/:id',
      async (tx, actor) =>
        ok(await updateDoctor(tx, actor, id, input, context)),
    );
  }
}
