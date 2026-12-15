import { Controller, Get, Query, Req } from '@nestjs/common';
import { AuthRuntime } from '../auth/auth-runtime';
import { Roles } from '../auth/roles.guard';
import { authorizedResource } from '../auth/authorized-resource';
import { bearer, invalidRequest, ok, type AuthRequest } from '../auth/http-policy';
import { searchQuery } from './search-policy';
import { globalSearch } from './search-service';

@Controller('search')
export class SearchController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Get()
  @Roles('GET /search')
  async search(@Query() raw: unknown, @Req() req: AuthRequest) {
    const query = searchQuery(raw);
    if (!query) invalidRequest();
    return ok(await authorizedResource(this.runtime.accounts, bearer(req.headers), 'GET /search', (tx, actor) => globalSearch(tx, actor, query)));
  }
}
