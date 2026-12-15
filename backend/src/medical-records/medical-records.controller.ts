import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_ATTACHMENT_BYTES } from './attachment-storage';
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
  clinicalNoteInput,
  openRecordInput,
  recordQuery,
  vitalsInput,
  medicationInput,
} from './record-policy';
import { historyInput } from './history-policy';
import {
  appendClinicalNote,
  appendVitals,
  openRecord,
  readRecords,
  appendHistory,
  releaseRecord,
  appendMedicalAttachment,
  appendMedicationNote,
} from './record-service';
function context(req: AuthRequest) {
  if (!req.authContext)
    throw new AuthHttpError(
      503,
      'SERVICE_UNAVAILABLE',
      'Request context unavailable.',
    );
  return req.authContext;
}
@Controller('medical-records')
export class MedicalRecordsController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Get(':patientId')
  @Roles('GET /medical-records/:patientId')
  read(
    @Param('patientId') patientId: string,
    @Query() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const q = recordQuery(raw);
    if (!isAuthId(patientId) || !q) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /medical-records/:patientId',
      (tx, actor) =>
        readRecords(tx, actor, patientId, q, this.runtime.clinicalKey),
    );
  }
  @Post()
  @Roles('POST /medical-records')
  open(@Body() raw: unknown, @Req() req: AuthRequest) {
    const input = openRecordInput(raw);
    if (!input) invalidRequest();
    const audit = context(req);
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'POST /medical-records',
      async (tx, actor) =>
        ok(await openRecord(tx, actor, input, this.runtime.clinicalKey, audit)),
    );
  }
  @Post(':id/notes')
  @Roles('POST /medical-records/:id/notes')
  note(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    const input = clinicalNoteInput(raw);
    if (!isAuthId(id) || !input) invalidRequest();
    const audit = context(req);
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'POST /medical-records/:id/notes',
      async (tx, actor) =>
        ok(
          await appendClinicalNote(
            tx,
            actor,
            id,
            input,
            this.runtime.clinicalKey,
            audit,
          ),
        ),
    );
  }
  @Post(':id/vitals')
  @Roles('POST /medical-records/:id/vitals')
  vitals(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const input = vitalsInput(raw);
    if (!isAuthId(id) || !input) invalidRequest();
    const audit = context(req);
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'POST /medical-records/:id/vitals',
      async (tx, actor) => ok(await appendVitals(tx, actor, id, input, audit)),
    );
  }
  @Post(':id/medication-notes')
  @Roles('POST /medical-records/:id/medication-notes')
  medicationNote(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const input = medicationInput(raw);
    if (!isAuthId(id) || !input) invalidRequest();
    const audit = context(req);
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'POST /medical-records/:id/medication-notes',
      async (tx, actor) =>
        ok(
          await appendMedicationNote(
            tx,
            actor,
            id,
            input,
            this.runtime.clinicalKey,
            audit,
          ),
        ),
    );
  }
  @Post(':id/history')
  @Roles('POST /medical-records/:id/history')
  history(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const input = historyInput(raw);
    if (!isAuthId(id) || !input) invalidRequest();
    const audit = context(req);
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'POST /medical-records/:id/history',
      async (tx, actor) =>
        ok(
          await appendHistory(
            tx,
            actor,
            id,
            input,
            this.runtime.clinicalKey,
            audit,
          ),
        ),
    );
  }
  @Post(':id/attachments')
  @Roles('POST /medical-records/:id/attachments')
  @UseInterceptors(
    FileInterceptor('file', {
      preservePath: true,
      limits: {
        fileSize: MAX_ATTACHMENT_BYTES + 1,
        files: 1,
        fields: 0,
        parts: 2,
        headerPairs: 32,
      },
    }),
  )
  attachment(
    @Param('id') id: string,
    @UploadedFile() file: unknown,
    @Body() body: unknown,
    @Req() req: AuthRequest,
  ) {
    if (
      !isAuthId(id) ||
      !file ||
      !body ||
      typeof body !== 'object' ||
      Object.keys(body).length !== 0
    )
      invalidRequest();
    const audit = context(req);
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'POST /medical-records/:id/attachments',
      async (tx, actor) =>
        ok(
          await appendMedicalAttachment(
            tx,
            actor,
            id,
            file,
            this.runtime.clinicalKey,
            audit,
          ),
        ),
    );
  }
  @Post(':id/release')
  @Roles('POST /medical-records/:id/release')
  release(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    if (
      !isAuthId(id) ||
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw) ||
      Object.getPrototypeOf(raw) !== Object.prototype ||
      Object.keys(raw).length !== 1 ||
      !Object.hasOwn(raw, 'confirm') ||
      (raw as { confirm?: unknown }).confirm !== true
    )
      invalidRequest();
    const audit = context(req);
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'POST /medical-records/:id/release',
      async (tx, actor) => ok(await releaseRecord(tx, actor, id, audit)),
    );
  }
}
