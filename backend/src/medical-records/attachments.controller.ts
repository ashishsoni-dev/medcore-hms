import {
  Controller,
  Get,
  Header,
  Param,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import { AuthRuntime } from '../auth/auth-runtime';
import { Roles } from '../auth/roles.guard';
import { authorizedResource } from '../auth/authorized-resource';
import { bearer, invalidRequest, type AuthRequest } from '../auth/http-policy';
import { isAuthId } from '../auth/auth-secrets';
import { readMedicalAttachment } from './record-service';
@Controller('attachments')
export class AttachmentsController {
  constructor(private readonly runtime: AuthRuntime) {}
  @Get(':id')
  @Roles('GET /attachments/:id')
  @Header('X-Content-Type-Options', 'nosniff')
  async download(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() req: AuthRequest,
  ) {
    if (
      !isAuthId(id) ||
      !query ||
      typeof query !== 'object' ||
      Object.keys(query).length
    )
      invalidRequest();
    const result = await authorizedResource(
      this.runtime.accounts,
      bearer(req.headers),
      'GET /attachments/:id',
      (tx, actor) =>
        readMedicalAttachment(tx, actor, id, this.runtime.clinicalKey),
    );
    return new StreamableFile(result.bytes, {
      type: 'application/octet-stream',
      disposition: `attachment; filename="${result.attachment.fileName}"`,
      length: result.bytes.length,
    });
  }
}
