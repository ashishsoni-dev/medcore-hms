import { Controller, Get, Header, Param, Query, Req, StreamableFile } from '@nestjs/common';
import { AuthRuntime } from '../auth/auth-runtime';
import { Roles } from '../auth/roles.guard';
import { authorizedResource } from '../auth/authorized-resource';
import { bearer, invalidRequest, type AuthRequest } from '../auth/http-policy';
import { isAuthId } from '../auth/auth-secrets';
import { renderLocalPdf } from '../documents/local-pdf';
import { emptyDocumentQuery, readInvoiceDocument, readReceiptDocument, verifiedBillingPdf } from './billing-documents';

@Controller()
export class BillingDocumentsController {
  constructor(private readonly runtime: AuthRuntime) {}

  @Get('invoices/:id/pdf')
  @Roles('GET /invoices/:id/pdf')
  @Header('X-Content-Type-Options', 'nosniff')
  async invoice(@Param('id') id: string, @Query() query: unknown, @Req() req: AuthRequest) {
    if (!isAuthId(id) || !emptyDocumentQuery(query)) invalidRequest();
    const token = bearer(req.headers);
    const bytes = await verifiedBillingPdf(
      () => authorizedResource(this.runtime.accounts, token, 'GET /invoices/:id/pdf', (tx, actor) => readInvoiceDocument(tx, actor, id)),
      renderLocalPdf,
    );
    return new StreamableFile(bytes, { type:'application/pdf', disposition:`attachment; filename="invoice-${id}.pdf"`, length:bytes.length });
  }

  @Get('payments/:id/receipt')
  @Roles('GET /payments/:id/receipt')
  @Header('X-Content-Type-Options', 'nosniff')
  async receipt(@Param('id') id: string, @Query() query: unknown, @Req() req: AuthRequest) {
    if (!isAuthId(id) || !emptyDocumentQuery(query)) invalidRequest();
    const token = bearer(req.headers);
    const bytes = await verifiedBillingPdf(
      () => authorizedResource(this.runtime.accounts, token, 'GET /payments/:id/receipt', (tx, actor) => readReceiptDocument(tx, actor, id)),
      renderLocalPdf,
    );
    return new StreamableFile(bytes, { type:'application/pdf', disposition:`attachment; filename="receipt-${id}.pdf"`, length:bytes.length });
  }
}
