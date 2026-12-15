import { Body, Controller, Get, Param, Patch, Post, HttpCode, Query, Req } from '@nestjs/common';
import { AuthRuntime } from '../auth/auth-runtime';
import { authorizedResource } from '../auth/authorized-resource';
import { bearer, ok, type AuthRequest } from '../auth/http-policy';
import { Roles } from '../auth/roles.guard';
import { listNotifications, markNotification, markAllNotifications, readNotificationDetail } from './inbox-service';

import { readNotificationRecord } from './notification-record';

@Controller('notifications')
export class InboxController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Get('me')
  @Roles('GET /notifications/me')
  async list(@Query() raw: unknown, @Req() req: AuthRequest) {
    return authorizedResource(this.runtime.accounts, bearer(req.headers), 'GET /notifications/me', (tx, actor) => listNotifications(tx, actor, raw));
  }
  @Get(':id/record')
  @Roles('GET /notifications/:id/record')
  async record(@Param('id') id: string, @Query() raw: unknown, @Req() req: AuthRequest) {
    return ok(await authorizedResource(this.runtime.accounts, bearer(req.headers), 'GET /notifications/:id/record', (tx, actor) => readNotificationRecord(tx, actor, id, raw)));
  }
  @Get(':id')
  @Roles('GET /notifications/:id')
  async detail(@Param('id') id: string, @Query() raw: unknown, @Req() req: AuthRequest) {
    return ok(await authorizedResource(this.runtime.accounts, bearer(req.headers), 'GET /notifications/:id', (tx, actor) => readNotificationDetail(tx, actor, id, raw)));
  }
  @Post('read-all')
  @HttpCode(200)
  @Roles('POST /notifications/read-all')
  async markAll(@Body() raw: unknown, @Req() req: AuthRequest) {
    return ok(await authorizedResource(this.runtime.accounts, bearer(req.headers), 'POST /notifications/read-all', (tx, actor) => markAllNotifications(tx, actor, raw)));
  }
  @Patch(':id')
  @Roles('PATCH /notifications/:id')
  async mark(@Param('id') id: string, @Body() raw: unknown, @Req() req: AuthRequest) {
    return ok(await authorizedResource(this.runtime.accounts, bearer(req.headers), 'PATCH /notifications/:id', (tx, actor) => markNotification(tx, actor, id, raw)));
  }
}
