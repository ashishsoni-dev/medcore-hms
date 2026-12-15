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
  patientDeleteBody,
  patientInput,
  patientQuery,
  patientUpdate,
} from './patient-policy';
import {
  archivePatient,
  createPatient,
  listPatients,
  readPatient,
  updatePatient,
} from './patient-service';

@Controller('patients')
export class PatientsController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Get()
  @Roles('GET /patients')
  async list(@Query() raw: unknown, @Req() req: AuthRequest) {
    const query = patientQuery(raw);
    if (!query) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /patients',
      (tx, actor) => listPatients(tx, actor, query),
    );
  }
  @Get(':id')
  @Roles('GET /patients/:id')
  async detail(@Param('id') id: string, @Req() req: AuthRequest) {
    if (!isAuthId(id)) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /patients/:id',
      async (tx, actor) => ok(await readPatient(tx, actor, id)),
    );
  }
  @Post()
  @Roles('POST /patients')
  async create(@Body() raw: unknown, @Req() req: AuthRequest) {
    const input = patientInput(raw),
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
      'POST /patients',
      async (tx, actor) => ok(await createPatient(tx, actor, input, context)),
    );
  }
  @Patch(':id')
  @Roles('PATCH /patients/:id')
  async update(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const input = patientUpdate(raw),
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
      'PATCH /patients/:id',
      async (tx, actor) =>
        ok(await updatePatient(tx, actor, id, input, context)),
    );
  }
  @Delete(':id')
  @Roles('DELETE /patients/:id')
  async archive(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const context = req.authContext;
    if (!isAuthId(id) || !patientDeleteBody(raw)) invalidRequest();
    if (!context)
      throw new AuthHttpError(
        503,
        'SERVICE_UNAVAILABLE',
        'Request context unavailable.',
      );
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'DELETE /patients/:id',
      async (tx, actor) => ok(await archivePatient(tx, actor, id, context)),
    );
  }
}
