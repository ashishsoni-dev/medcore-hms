import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { AuthRuntime } from '../auth/auth-runtime';
import { authorizedResource } from '../auth/authorized-resource';
import { AuthHttpError, bearer, ok, type AuthRequest } from '../auth/http-policy';
import { Roles } from '../auth/roles.guard';
import { createSubscription, listSubscriptions, updateSubscription } from './subscription-service';

@Controller()
export class SubscriptionsController {
  constructor(private readonly runtime: AuthRuntime) {}
  private context(req: AuthRequest) {
    if (!req.authContext) throw new AuthHttpError(503, 'SERVICE_UNAVAILABLE', 'Request context unavailable.');
    return req.authContext;
  }
  @Get('hospitals/:id/subscriptions')
  @Roles('GET /hospitals/:id/subscriptions')
  async list(@Param('id') id: string, @Query() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'GET /hospitals/:id/subscriptions', (tx, actor) => listSubscriptions(tx, actor, id, raw));
  }
  @Post('hospitals/:id/subscriptions')
  @Roles('POST /hospitals/:id/subscriptions')
  async create(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    const context = this.context(req);
    return ok(await authorizedResource(this.runtime.accounts, bearer(req.headers), 'POST /hospitals/:id/subscriptions', (tx, actor) => createSubscription(tx, actor, id, raw, context)));
  }
  @Patch('subscriptions/:id')
  @Roles('PATCH /subscriptions/:id')
  async update(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    const context = this.context(req);
    return ok(await authorizedResource(this.runtime.accounts, bearer(req.headers), 'PATCH /subscriptions/:id', (tx, actor) => updateSubscription(tx, actor, id, raw, context)));
  }
}
