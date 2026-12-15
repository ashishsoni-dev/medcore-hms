import { Body, Controller, Get, Header, Param, Patch, Post, Query, Req, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_ATTACHMENT_BYTES } from '../medical-records/attachment-storage';
import { listLabPdfs, readLabPdf, uploadLabPdf } from './attachment-service';
import { AuthRuntime } from '../auth/auth-runtime';
import { authorizedResource } from '../auth/authorized-resource';
import { AuthHttpError, bearer, invalidRequest, ok, type AuthRequest } from '../auth/http-policy';
import { Roles } from '../auth/roles.guard';
import { submitLabResults } from './result-service';
import { reviewLabOrder } from './review-service';
import { labReportFormat } from './report-policy';
import { authorizeLabReport, readLabReport } from './report-service';
import { renderLabReportPdf } from './report-pdf';
import { collectLabSample, createLabOrder, listLabOrders, startLabProcessing } from './order-service';
function context(req: AuthRequest) {
  if (!req.authContext) throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Request context unavailable.');
  return req.authContext;
}
@Controller('lab-orders')
export class LabOrdersController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Get()
  @Roles('GET /lab-orders')
  list(@Query() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'GET /lab-orders', (tx, actor) => listLabOrders(tx, actor, raw));
  }
  @Post()
  @Roles('POST /lab-orders')
  create(@Body() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'POST /lab-orders', async (tx, actor) => ok(await createLabOrder(tx, actor, raw, context(req))));
  }
  @Post(':id/collect')
  @Roles('POST /lab-orders/:id/collect')
  collect(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'POST /lab-orders/:id/collect', async (tx, actor) => ok(await collectLabSample(tx, actor, id, raw, context(req))));
  }
  @Patch(':id/status')
  @Roles('PATCH /lab-orders/:id/status')
  process(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'PATCH /lab-orders/:id/status', async (tx, actor) => ok(await startLabProcessing(tx, actor, id, raw, context(req))));
  }
  @Patch(':id/result')
  @Roles('PATCH /lab-orders/:id/result')
  result(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'PATCH /lab-orders/:id/result', async (tx, actor) => ok(await submitLabResults(tx, actor, id, raw, this.runtime.clinicalKey, context(req))));
  }
  @Post(':id/attachments')
  @Roles('POST /lab-orders/:id/attachments')
  @UseInterceptors(FileInterceptor('file', { preservePath: true, limits: { fileSize: MAX_ATTACHMENT_BYTES + 1, files: 1, fields: 0, parts: 2, headerPairs: 32 } }))
  upload(@Param('id') id: string, @UploadedFile() file: unknown, @Body() body: unknown, @Query() query: unknown, @Req() req: AuthRequest) {
    if (!file || !body || typeof body !== 'object' || Object.keys(body).length || !query || typeof query !== 'object' || Object.keys(query).length) invalidRequest();
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'POST /lab-orders/:id/attachments', async (tx, actor) => ok(await uploadLabPdf(tx, actor, id, file, this.runtime.clinicalKey, context(req))));
  }
  @Get(':id/report')
  @Roles('GET /lab-orders/:id/report')
  @Header('X-Content-Type-Options', 'nosniff')
  async report(@Param('id') id: string, @Query() raw: unknown, @Req() req: AuthRequest) {
    const format = labReportFormat(raw);
    if (!format) invalidRequest();
    const token = bearer(req.headers), permission = 'GET /lab-orders/:id/report';
    if (format === 'uploads') return authorizedResource(this.runtime.accounts, token, permission, async (tx, actor) => ok(await listLabPdfs(tx, actor, await readLabReport(tx, actor, id, this.runtime.clinicalKey))));
    if (format === 'attachment') {
      const attachmentId = (raw as { attachmentId: string }).attachmentId;
      const result = await authorizedResource(this.runtime.accounts, token, permission, async (tx, actor) => readLabPdf(tx, actor, await readLabReport(tx, actor, id, this.runtime.clinicalKey), attachmentId, this.runtime.clinicalKey));
      return new StreamableFile(result.bytes, { type: 'application/octet-stream', disposition: `attachment; filename="${result.attachment.fileName}"`, length: result.bytes.length });
    }
    const report = await authorizedResource(this.runtime.accounts, token, permission, (tx, actor) => readLabReport(tx, actor, id, this.runtime.clinicalKey, format === 'pdf'));
    if (format === 'detail') return ok(report);
    // Release the authorized transaction during browser printing; recheck before returning bytes.
    const bytes = await renderLabReportPdf(report);
    await authorizedResource(this.runtime.accounts, token, permission, (tx, actor) => authorizeLabReport(tx, actor, id, true));
    return new StreamableFile(bytes, { type: 'application/pdf', disposition: `attachment; filename="lab-report-${id}.pdf"`, length: bytes.length });
  }
  @Post(':id/review')
  @Roles('POST /lab-orders/:id/review')
  review(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'POST /lab-orders/:id/review', async (tx, actor) => ok(await reviewLabOrder(tx, actor, id, raw, this.runtime.clinicalKey, context(req))));
  }
}
