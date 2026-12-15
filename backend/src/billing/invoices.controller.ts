import { Body, Controller, Delete, Get, HttpCode, Post, Param, Query, Req } from '@nestjs/common';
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
  billingSelectionQuery,
  invoiceInput,
  invoiceFinalizeInput,
  invoiceLineInput,
  invoiceQuery,
} from './invoice-policy';
import {
  addInvoiceItem,
  billingSelections,
  createInvoice,
  invoiceDetail,
  listInvoices,
} from './invoice-service';
import { checkoutPermission } from './gateway-checkout';
import { receiveTestCheckout, type CheckoutHttpRequest } from './gateway-checkout-http';
import { finalizeInvoice } from './invoice-finalization';
import { listInvoicePayments, recordCashPayment, removeDraftItem } from './invoice-payments';
@Controller('invoices')
export class InvoicesController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Get()
  @Roles('GET /invoices')
  list(@Query() raw: unknown, @Req() req: AuthRequest) {
    const selection = billingSelectionQuery(raw);
    if (selection)
      return authorizedResource(
        this.runtime.accounts,
        bearer(req.headers),
        'GET /invoices',
        (tx, actor) => billingSelections(tx, actor, selection),
      );
    const q = invoiceQuery(raw);
    if (!q) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /invoices',
      (tx, actor) => listInvoices(tx, actor, q),
    );
  }
  @Get(':id')
  @Roles('GET /invoices/:id')
  async detail(@Param('id') id: string, @Req() req: AuthRequest) {
    if (!isAuthId(id)) invalidRequest();
    return ok(
      await authorizedResource(
        this.runtime.accounts,
        bearer(req.headers),
        'GET /invoices/:id',
        (tx, actor) => invoiceDetail(tx, actor, id),
      ),
    );
  }
  @Post()
  @Roles('POST /invoices')
  async create(@Body() raw: unknown, @Req() req: AuthRequest) {
    const input = invoiceInput(raw);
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
        'POST /invoices',
        (tx, actor) => createInvoice(tx, actor, input.appointmentId, context),
      ),
    );
  }
  @Post(':id/items')
  @Roles('POST /invoices/:id/items')
  async add(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    const input = invoiceLineInput(raw);
    if (!isAuthId(id) || !input) invalidRequest();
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
        'POST /invoices/:id/items',
        (tx, actor) => addInvoiceItem(tx, actor, id, input, context),
      ),
    );
  }
  @Post(':id/finalize')
  @Roles('POST /invoices/:id/finalize')
  async finalize(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    const input = invoiceFinalizeInput(raw);
    if (!isAuthId(id) || !input) invalidRequest();
    const context = req.authContext;
    if (!context)
      throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Request context unavailable.');
    return ok(
      await authorizedResource(
        this.runtime.accounts,
        bearer(req.headers),
        'POST /invoices/:id/finalize',
        (tx, actor) => finalizeInvoice(tx, actor, id, input, context),
      ),
    );
  }

  @Delete(':id/items/:itemId')
  @Roles('DELETE /invoices/:id/items/:itemId')
  async remove(@Param('id') id: string, @Param('itemId') itemId: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    if (!isAuthId(id) || !isAuthId(itemId) || (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== 0))) invalidRequest();
    const context = req.authContext;
    if (!context) throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Request context unavailable.');
    return ok(await authorizedResource(this.runtime.accounts, bearer(req.headers), 'DELETE /invoices/:id/items/:itemId', (tx, actor) => removeDraftItem(tx, actor, id, itemId, context)));
  }
  @Get(':id/payments')
  @Roles('GET /invoices/:id/payments')
  payments(@Param('id') id: string, @Query() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'GET /invoices/:id/payments', (tx, actor) => listInvoicePayments(tx, actor, id, raw));
  }
  @Post(':id/checkout')
  @HttpCode(200)
  @Roles(checkoutPermission)
  checkout(@Param('id') id: string, @Body() raw: unknown, @Req() req: CheckoutHttpRequest) {
    return receiveTestCheckout(this.runtime, id, req, raw);
  }
  @Post(':id/cash-payments')
  @Roles('POST /invoices/:id/cash-payments')
  async cash(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    const context = req.authContext;
    if (!context) throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Request context unavailable.');
    return ok(await authorizedResource(this.runtime.accounts, bearer(req.headers), 'POST /invoices/:id/cash-payments', (tx, actor) => recordCashPayment(tx, actor, id, raw, context)));
  }

}
