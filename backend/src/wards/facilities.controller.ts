import {
  Body,
  Controller,
  Get,
  Patch,
  Post,
  Param,
  Query,
  Req,
} from '@nestjs/common';
import type { FacilityKind } from '@medcore/types';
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
  facilityInput,
  facilityQuery,
  facilityRoutes,
} from './facility-policy';
import {
  listFacilities,
  createFacility,
  updateFacility,
} from './facility-service';
@Controller()
export class FacilitiesController {
  constructor(private readonly runtime: AuthRuntime) {}
  private read(kind: FacilityKind, raw: unknown, req: AuthRequest) {
    const query = facilityQuery(kind, raw);
    if (!query) invalidRequest();
    return authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      `GET /${facilityRoutes[kind]}`,
      (tx, actor) => listFacilities(tx, actor, kind, query),
    );
  }
  private async write(
    kind: FacilityKind,
    raw: unknown,
    req: AuthRequest,
    id?: string,
  ) {
    const input = facilityInput(kind, raw, id !== undefined);
    if (!input || (id !== undefined && !isAuthId(id))) invalidRequest();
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
        id
          ? `PATCH /${facilityRoutes[kind]}/:id`
          : `POST /${facilityRoutes[kind]}`,
        (tx, actor) =>
          id
            ? updateFacility(tx, actor, kind, id, input, context)
            : createFacility(tx, actor, kind, input, context),
      ),
    );
  }
  @Get('wards')
  @Roles('GET /wards')
  wards(@Query() raw: unknown, @Req() req: AuthRequest) {
    return this.read('WARD', raw, req);
  }
  @Post('wards')
  @Roles('POST /wards')
  createWard(@Body() raw: unknown, @Req() req: AuthRequest) {
    return this.write('WARD', raw, req);
  }
  @Patch('wards/:id')
  @Roles('PATCH /wards/:id')
  editWard(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.write('WARD', raw, req, id);
  }
  @Get('rooms')
  @Roles('GET /rooms')
  rooms(@Query() raw: unknown, @Req() req: AuthRequest) {
    return this.read('ROOM', raw, req);
  }
  @Post('rooms')
  @Roles('POST /rooms')
  createRoom(@Body() raw: unknown, @Req() req: AuthRequest) {
    return this.write('ROOM', raw, req);
  }
  @Patch('rooms/:id')
  @Roles('PATCH /rooms/:id')
  editRoom(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.write('ROOM', raw, req, id);
  }
  @Get('beds')
  @Roles('GET /beds')
  beds(@Query() raw: unknown, @Req() req: AuthRequest) {
    return this.read('BED', raw, req);
  }
  @Post('beds')
  @Roles('POST /beds')
  createBed(@Body() raw: unknown, @Req() req: AuthRequest) {
    return this.write('BED', raw, req);
  }
  @Patch('beds/:id')
  @Roles('PATCH /beds/:id')
  editBed(
    @Param('id') id: string,
    @Body() raw: unknown,
    @Req() req: AuthRequest,
  ) {
    return this.write('BED', raw, req, id);
  }
}
