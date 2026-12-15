'use client';

import { useLayoutEffect, useState } from 'react';
import Link from 'next/link';
import { Info, RefreshCw } from 'lucide-react';
import type { ApiPage, CurrentUser, PatientInsuranceClaim } from '@medcore/types';
import { authClient, authErrorMessage } from '../../lib/auth-client';
import { billingMoney } from '../../lib/invoice-wire';
import { patientClaimQuery, patientClaimStatuses } from '../../lib/insurance-wire';
import { portalHref } from '../../lib/portal-live';
import { DataTable, Pagination, type DataColumn } from '../shared/data-table';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent } from '../ui/card';
import { Input, Select } from '../ui/input';

const labels:Record<PatientInsuranceClaim['status'],string>={SUBMITTED:'Submitted',APPROVED:'Approved',REJECTED:'Rejected'};
const date=(value:string)=>new Intl.DateTimeFormat('en-IN',{dateStyle:'medium'}).format(new Date(value));
const columns:DataColumn<PatientInsuranceClaim>[]=[
  {key:'provider',header:'Insurance provider / Invoice',cell:r=><><p className="font-semibold">{r.provider}</p><p className="text-xs text-muted-foreground">{r.invoiceNumber}</p></>},
  {key:'status',header:'Claim status',cell:r=><Badge tone={r.status==='APPROVED'?'success':r.status==='REJECTED'?'danger':'warning'}>{labels[r.status]}</Badge>},
  {key:'requested',header:'Requested',cell:r=>billingMoney(r.requestedAmount)},
  {key:'approved',header:'Approved',cell:r=>r.approvedAmount===null?'Not confirmed':billingMoney(r.approvedAmount)},
  {key:'outstanding',header:'Invoice outstanding',cell:r=>billingMoney(r.outstanding)},
  {key:'updated',header:'Last updated',cell:r=>date(r.updatedAt)},
];
type Query={page:number;search:string;status:PatientInsuranceClaim['status']|''};
type Read={data:ApiPage<PatientInsuranceClaim>|null;error:string};

export function PatientInsuranceHistory({user}:{user:CurrentUser}) {
  const [search,setSearch]=useState('');
  const [query,setQuery]=useState<Query>({page:1,search:'',status:''});
  const [revision,setRevision]=useState(0);
  const [read,setRead]=useState<Read>({data:null,error:''});
  const refresh=()=>setRevision(n=>n+1);
  useLayoutEffect(()=>{
    let active=true;
    setRead({data:null,error:''});
    void Promise.resolve().then(async()=>{
      if (!active) return;
      const data=await authClient().patientInsuranceClaims(user,query.page,query.search,query.status||undefined);
      if (active) setRead({data,error:''});
    }).catch((failure:unknown)=>{if(active)setRead({data:null,error:authErrorMessage(failure)});});
    return ()=>{active=false;};
  },[user,query,revision]);
  const result=read.data;
  const outsidePage=result!==null && query.page>Math.max(1,result.meta.totalPages);
  return <Card className="cl-panel"><CardContent className="space-y-4 p-0">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-lg font-semibold">Insurance details</h2><p className="text-sm text-muted-foreground">Track your submitted insurance claims and their current status.</p></div><Button variant="outline" size="sm" onClick={refresh}><RefreshCw /> Refresh</Button></div>
    <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();if(patientClaimQuery(1,search,query.status||undefined))setQuery(q=>({...q,page:1,search:search.trim()}));}}>
      <label className="min-w-40 flex-1 text-sm font-medium">Search claims<Input type="search" maxLength={120} placeholder="Provider or invoice number" value={search} onChange={e=>setSearch(e.target.value)} /></label>
      <Button type="submit" variant="outline" disabled={!patientClaimQuery(1,search,query.status||undefined)}>Search</Button>
      <label className="text-sm font-medium">Claim status<Select value={query.status} onChange={e=>{const status=e.target.value;if(status===''||patientClaimStatuses.includes(status as PatientInsuranceClaim['status']))setQuery(q=>({...q,page:1,status:status as Query['status']}));}}><option value="">All statuses</option>{patientClaimStatuses.map(status=><option key={status} value={status}>{labels[status]}</option>)}</Select></label>
    </form>
    {read.error?<ErrorState description={read.error} onRetry={refresh}/>:!result?<LoadingState label="Loading insurance claims…"/>:outsidePage?<div className="space-y-2"><EmptyState title="This page is no longer available" description="Your claim history has changed."/><Button variant="outline" onClick={()=>setQuery(q=>({...q,page:1}))}>Return to first page</Button></div>:<>
      {result.data.length?<DataTable rows={result.data} columns={columns} rowKey={r=>r.id} caption="Your insurance claim history"/>:<EmptyState title="No matching insurance claims" description="Only your submitted, approved or rejected claims appear here."/>}
      <Pagination page={query.page} pageSize={result.meta.limit} total={result.meta.total} onPageChange={page=>setQuery(q=>({...q,page}))}/>
    </>}
    <div className="po-info"><Info aria-hidden="true"/><span>Claim approval does not record a payment or reduce your invoice balance. Contact the hospital billing team for policy details and supporting documents.</span><Link prefetch={false} href={portalHref('billing')}>View invoices</Link></div>
  </CardContent></Card>;
}
