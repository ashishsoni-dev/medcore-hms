import { Body, Controller, Get, Header, Param, Patch, Post, Query, Req, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_ATTACHMENT_BYTES } from '../medical-records/attachment-storage';
import { claimAttachmentQuery } from './insurance-policy';
import { listClaimDocuments, readClaimDocument, uploadClaimDocument } from './insurance-attachments';
import { AuthRuntime } from '../auth/auth-runtime';
import { authorizedResource } from '../auth/authorized-resource';
import { AuthHttpError, bearer, invalidRequest, ok, type AuthRequest } from '../auth/http-policy';
import { Roles } from '../auth/roles.guard';
import { confirmReconciliation, createClaim, listClaims, listPatientClaims, listReconciliation, updateClaim } from './insurance-service';

@Controller()
export class InsuranceController {
  constructor(private readonly runtime:AuthRuntime) {}
  @Get('insurance-claims')
  @Roles('GET /insurance-claims')
  async claims(@Query() raw:unknown,@Req() req:AuthRequest) {
    return authorizedResource(this.runtime.accounts,bearer(req.headers),'GET /insurance-claims',(tx,actor)=>listClaims(tx,actor,raw,this.runtime.clinicalKey));
  }
  @Get('insurance-claims/me')
  @Roles('GET /insurance-claims/me')
  async patientClaims(@Query() raw:unknown,@Req() req:AuthRequest) {
    return authorizedResource(this.runtime.accounts,bearer(req.headers),'GET /insurance-claims/me',(tx,actor)=>listPatientClaims(tx,actor,raw));
  }
  @Post('insurance-claims')
  @Roles('POST /insurance-claims')
  async create(@Body() raw:unknown,@Req() req:AuthRequest) {
    const context=req.authContext;
    if (!context) throw new AuthHttpError(503,'SERVICE_UNAVAILABLE','Request context unavailable.');
    return ok(await authorizedResource(this.runtime.accounts,bearer(req.headers),'POST /insurance-claims',(tx,actor)=>createClaim(tx,actor,raw,this.runtime.clinicalKey,context)));
  }
  @Patch('insurance-claims/:id')
  @Roles('PATCH /insurance-claims/:id')
  async update(@Param('id') id:string,@Body() raw:unknown,@Req() req:AuthRequest) {
    const context=req.authContext;
    if (!context) throw new AuthHttpError(503,'SERVICE_UNAVAILABLE','Request context unavailable.');
    return ok(await authorizedResource(this.runtime.accounts,bearer(req.headers),'PATCH /insurance-claims/:id',(tx,actor)=>updateClaim(tx,actor,id,raw,this.runtime.clinicalKey,context)));
  }
  @Get('payments/reconciliation')
  @Roles('GET /payments/reconciliation')
  async reconciliation(@Query() raw:unknown,@Req() req:AuthRequest) {
    return authorizedResource(this.runtime.accounts,bearer(req.headers),'GET /payments/reconciliation',(tx,actor)=>listReconciliation(tx,actor,raw));
  }
  @Post('insurance-claims/:id/attachments')
  @Roles('POST /insurance-claims/:id/attachments')
  @UseInterceptors(FileInterceptor('file', { preservePath:true, limits:{fileSize:MAX_ATTACHMENT_BYTES+1,files:1,fields:0,parts:2,headerPairs:32} }))
  async upload(@Param('id') id:string,@UploadedFile() file:unknown,@Body() body:unknown,@Query() query:unknown,@Req() req:AuthRequest) {
    if (!file || !body || typeof body!=='object' || Object.keys(body).length || !query || typeof query!=='object' || Object.keys(query).length) invalidRequest();
    const context=req.authContext;
    if (!context) throw new AuthHttpError(503,'SERVICE_UNAVAILABLE','Request context unavailable.');
    return authorizedResource(this.runtime.accounts,bearer(req.headers),'POST /insurance-claims/:id/attachments',async(tx,actor)=>ok(await uploadClaimDocument(tx,actor,id,file,this.runtime.clinicalKey,context)));
  }
  @Get('insurance-claims/:id/attachments')
  @Roles('GET /insurance-claims/:id/attachments')
  @Header('X-Content-Type-Options','nosniff')
  async documents(@Param('id') id:string,@Query() raw:unknown,@Req() req:AuthRequest) {
    const q=claimAttachmentQuery(raw);
    if (!q) invalidRequest();
    const token=bearer(req.headers),permission='GET /insurance-claims/:id/attachments';
    const attachmentId=q.attachmentId;
    if (attachmentId===null) return authorizedResource(this.runtime.accounts,token,permission,async(tx,actor)=>ok(await listClaimDocuments(tx,actor,id)));
    const result=await authorizedResource(this.runtime.accounts,token,permission,(tx,actor)=>readClaimDocument(tx,actor,id,attachmentId,this.runtime.clinicalKey));
    return new StreamableFile(result.bytes,{type:'application/octet-stream',disposition:`attachment; filename="${result.attachment.fileName}"`,length:result.bytes.length});
  }
  @Post('payments/:id/reconcile')
  @Roles('POST /payments/:id/reconcile')
  async reconcile(@Param('id') id:string,@Body() raw:unknown,@Req() req:AuthRequest) {
    const context=req.authContext;
    if (!context) throw new AuthHttpError(503,'SERVICE_UNAVAILABLE','Request context unavailable.');
    return authorizedResource(this.runtime.accounts,bearer(req.headers),'POST /payments/:id/reconcile',async(tx,actor)=>ok(await confirmReconciliation(tx,actor,id,raw,context)));
  }
}
