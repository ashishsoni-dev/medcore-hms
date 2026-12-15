import { Controller, Get, Query, Req } from '@nestjs/common';
import { AuthRuntime } from '../auth/auth-runtime';
import { Roles } from '../auth/roles.guard';
import { authorizedResource } from '../auth/authorized-resource';
import { bearer, invalidRequest, ok, type AuthRequest } from '../auth/http-policy';
import { analyticsQuery, type ReportPermission } from './analytics-policy';
import { readAnalytics } from './analytics-service';

@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly runtime: AuthRuntime) {}
  private async report(raw: unknown, req: AuthRequest, permission: ReportPermission) {
    const query = analyticsQuery(raw, permission);
    if (!query) invalidRequest();
    return ok(await authorizedResource(this.runtime.accounts, bearer(req.headers), permission, (tx, actor) => readAnalytics(tx, actor, query)));
  }
  @Get('revenue')
  @Roles('GET /analytics/revenue')
  revenue(@Query() raw: unknown, @Req() req: AuthRequest) { return this.report(raw, req, 'GET /analytics/revenue'); }
  @Get('operations')
  @Roles('GET /analytics/operations')
  operations(@Query() raw: unknown, @Req() req: AuthRequest) { return this.report(raw, req, 'GET /analytics/operations'); }
}
