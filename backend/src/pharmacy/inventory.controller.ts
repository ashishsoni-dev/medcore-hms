import { fulfillPrescription } from './dispensing-service';
import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { AuthRuntime } from '../auth/auth-runtime';
import { Roles } from '../auth/roles.guard';
import { authorizedResource } from '../auth/authorized-resource';
import { AuthHttpError, bearer, ok, type AuthRequest } from '../auth/http-policy';
import { adjustBatch, createMedicine, listBatches, listMovements, quarantineBatch, receiveBatch, updateMedicine } from './inventory-service';

function context(req: AuthRequest) {
  if (!req.authContext) throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Request context unavailable.');
  return req.authContext;
}
@Controller()
export class InventoryController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Post('medicines')
  @Roles('POST /medicines')
  create(@Body() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'POST /medicines', async (tx, actor) => ok(await createMedicine(tx, actor, raw, context(req))));
  }
  @Patch('medicines/:id')
  @Roles('PATCH /medicines/:id')
  update(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'PATCH /medicines/:id', async (tx, actor) => ok(await updateMedicine(tx, actor, id, raw, context(req))));
  }
  @Get('medicine-batches')
  @Roles('GET /medicine-batches')
  batches(@Query() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'GET /medicine-batches', (tx, actor) => listBatches(tx, actor, raw));
  }
  @Post('medicine-batches')
  @Roles('POST /medicine-batches')
  receive(@Body() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'POST /medicine-batches', async (tx, actor) => ok(await receiveBatch(tx, actor, raw, context(req))));
  }
  @Post('medicine-batches/:id/adjust')
  @Roles('POST /medicine-batches/:id/adjust')
  adjust(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'POST /medicine-batches/:id/adjust', async (tx, actor) => ok(await adjustBatch(tx, actor, id, raw, context(req))));
  }
  @Post('medicine-batches/:id/quarantine')
  @Roles('POST /medicine-batches/:id/quarantine')
  quarantine(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'POST /medicine-batches/:id/quarantine', async (tx, actor) => ok(await quarantineBatch(tx, actor, id, raw, context(req))));
  }
  @Get('stock-movements')
  @Roles('GET /stock-movements')
  movements(@Query() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'GET /stock-movements', (tx, actor) => listMovements(tx, actor, raw));
  }
  @Post('prescriptions/:id/verify')
  @Roles('POST /prescriptions/:id/verify')
  verify(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'POST /prescriptions/:id/verify', async (tx, actor) => ok(await fulfillPrescription(tx, actor, id, 'verify', raw, this.runtime.clinicalKey, context(req))));
  }
  @Post('prescriptions/:id/dispense')
  @Roles('POST /prescriptions/:id/dispense')
  dispense(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'POST /prescriptions/:id/dispense', async (tx, actor) => ok(await fulfillPrescription(tx, actor, id, 'dispense', raw, this.runtime.clinicalKey, context(req))));
  }
}
