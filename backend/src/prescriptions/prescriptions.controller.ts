import {
  Body,
  Controller,
  Get,
  Header,
  StreamableFile,
  Param,
  Post,
  Query,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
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
  MAX_SIGNATURE_BYTES,
  medicineQuery,
  prescriptionQuery,
  prescriptionInput,
} from './prescription-policy';
import {
  searchMedicines,
  issuePrescription,
  listPrescriptions,
  saveSignature,
  readPrescriptionDocument,
  authorizePrescriptionPdf,
} from './prescription-service';
import { renderPrescriptionPdf } from './prescription-pdf';
function context(req: AuthRequest) {
  if (!req.authContext)
    throw new AuthHttpError(
      503,
      'SERVICE_UNAVAILABLE',
      'Request context unavailable.',
    );
  return req.authContext;
}
@Controller()
export class PrescriptionsController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Get('medicines')
  @Roles('GET /medicines')
  medicines(@Query() raw: unknown, @Req() req: AuthRequest) {
    const q = medicineQuery(raw);
    if (!q) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /medicines',
      (tx, actor) => searchMedicines(tx, actor, q),
    );
  }
  @Get('prescriptions')
  @Roles('GET /prescriptions')
  list(@Query() raw: unknown, @Req() req: AuthRequest) {
    const q = prescriptionQuery(raw);
    if (!q) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /prescriptions',
      (tx, actor) => listPrescriptions(tx, actor, q, this.runtime.clinicalKey),
    );
  }
  @Get('prescriptions/:id/pdf')
  @Roles('GET /prescriptions/:id/pdf')
  @Header('X-Content-Type-Options', 'nosniff')
  async pdf(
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
    const token = bearer(req.headers),
      permission = 'GET /prescriptions/:id/pdf';
    const source = await authorizedResource(
      this.runtime.accounts,
      token,
      permission,
      (tx, actor) =>
        readPrescriptionDocument(tx, actor, id, this.runtime.clinicalKey),
    );
    // Never hold an account/clinical transaction during browser startup or PDF printing.
    const bytes = await renderPrescriptionPdf(
      source.document,
      source.signature,
    );
    await authorizedResource(
      this.runtime.accounts,
      token,
      permission,
      (tx, actor) => authorizePrescriptionPdf(tx, actor, id),
    );
    return new StreamableFile(bytes, {
      type: 'application/pdf',
      disposition: `attachment; filename="prescription-${id}.pdf"`,
      length: bytes.length,
    });
  }
  @Post('prescriptions')
  @Roles('POST /prescriptions')
  issue(@Body() raw: unknown, @Req() req: AuthRequest) {
    const input = prescriptionInput(raw);
    if (!input) invalidRequest();
    const audit = context(req);
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'POST /prescriptions',
      async (tx, actor) =>
        ok(
          await issuePrescription(
            tx,
            actor,
            input,
            this.runtime.clinicalKey,
            audit,
          ),
        ),
    );
  }
  @Post('doctors/:id/signature')
  @Roles('POST /doctors/:id/signature')
  @UseInterceptors(
    FileInterceptor('file', {
      preservePath: true,
      limits: {
        fileSize: MAX_SIGNATURE_BYTES + 1,
        files: 1,
        fields: 0,
        parts: 2,
        headerPairs: 32,
      },
    }),
  )
  signature(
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
      'POST /doctors/:id/signature',
      async (tx, actor) =>
        ok(
          await saveSignature(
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
}
