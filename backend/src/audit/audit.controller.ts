import { Controller, Get, Query, Req } from '@nestjs/common';
import { AuthRuntime } from '../auth/auth-runtime';
import { Roles } from '../auth/roles.guard';
import { authorizedResource } from '../auth/authorized-resource';
import { bearer, invalidRequest, type AuthRequest } from '../auth/http-policy';
import { auditQuery } from './audit-policy';
import { listAuditEntries } from './audit-service';

@Controller('audit-logs')
export class AuditController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Get()
  @Roles('GET /audit-logs')
  async list(@Query() raw: unknown, @Req() req: AuthRequest) {
    const query = auditQuery(raw);
    if (!query) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /audit-logs',
      (tx, actor) => listAuditEntries(tx, actor, query),
    );
  }
}
