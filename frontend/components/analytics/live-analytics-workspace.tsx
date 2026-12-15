'use client';

import { useLayoutEffect, useState, type FormEvent } from 'react';
import { Activity, BarChart3, Download, Info, ShieldCheck } from 'lucide-react';
import type { CurrentUser, LiveReport, LiveReportId, LiveReportQuery } from '@medcore/types';
import type { AnalyticsReport } from '../../constants/analytics-preview';
import { aggregateCsv, canReadAnalytics, defaultLiveReport, departmentReport, liveReportSpecs, reportIds, reportQuery, reportUnit, snapshotReport } from '../../lib/analytics-live';
import { authClient, authErrorMessage } from '../../lib/auth-client';
import { reportValue } from '../../lib/analytics-format';
import { PageHeader } from '../shared/page-header';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Input, Label, Select } from '../ui/input';
import { AnalyticsChart } from './analytics-chart';

type Category = 'financial'|'service'|'patient'|'custom';
const categories: {id:Category;label:string}[]=[{id:'financial',label:'Financial reports'},{id:'service',label:'Service reports'},{id:'patient',label:'Patient reports'},{id:'custom',label:'Custom report'}];
const sourceLabels: Record<string,string>={CONSULTATION:'Consultation',LAB:'Laboratory',PHARMACY:'Pharmacy',ROOM:'Room charges'};
const labelFor=(label:string, report:LiveReportId)=>report==='services'&&Object.prototype.hasOwnProperty.call(sourceLabels,label)?sourceLabels[label]:label;
function download(report: LiveReport) {
  const url=URL.createObjectURL(new Blob(['\uFEFF',aggregateCsv(report)],{type:'text/csv;charset=utf-8'}));
  const anchor=document.createElement('a');anchor.href=url;anchor.download=`medcore-${report.report}-${report.to}.csv`;document.body.append(anchor);anchor.click();anchor.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function Results({data}:{data:LiveReport}) {
  const spec=liveReportSpecs[data.report], [series,setSeries]=useState(0);
  const sums=spec.columns.map((_,i)=>data.rows.reduce((n,r)=>n+r.values[i],0));
  const metrics=spec.columns.map((label,i)=>({label,value:sums[i],unit:reportUnit(data.report,i),detail: data.report==='doctors' && i===1?'Doctor-days in period':'Authorized aggregate'}));
  const selected=spec.columns[Math.min(series,spec.columns.length-1)];
  const chart:AnalyticsReport={id:data.report,title:spec.title,description:spec.description,unit:reportUnit(data.report,Math.min(series,spec.columns.length-1)),chartTitle:selected,points:data.rows.map((r,i)=>({label:data.report==='occupancy'?`${labelFor(r.label,data.report)} (${i+1})`:labelFor(r.label,data.report),value:r.values[Math.min(series,spec.columns.length-1)]})),metrics,columns:[...spec.columns],rows:[]};
  return <>
    <div className="ar-metrics">{metrics.map(m=><Card className="ar-metric" key={m.label}><span className="ar-icon"><Activity aria-hidden="true" /></span><div><p>{m.label}</p><strong>{reportValue(m.value,m.unit)}</strong><small>{m.detail}</small></div></Card>)}</div>
    <div className="ar-report-grid">
      <Card className="cl-panel ar-chart-card"><div className="cl-panel-head"><div><p className="cl-kicker">Report visualization</p><h2>{spec.title}</h2><p>{spec.description}</p></div></div>
        {data.report==='occupancy' && data.rows.length ? <div className="ar-heatmap"><div className="ar-legend"><span><i className="ar-occupied"/>Occupied</span><span><i className="ar-available"/>Available</span><span><i className="ar-unavailable"/>Unavailable</span></div>{data.rows.map(r=>{const total=r.values.reduce((a,b)=>a+b,0);return <div className="ar-heat-row" key={r.key}><div><strong>{r.label}</strong><span>{r.values[0]}/{total} occupied</span></div><div className="flex h-4 overflow-hidden rounded-md" role="img" aria-label={`${r.label}: ${r.values.join(', ')} occupied, available, unavailable`}>{r.values.map((n,i)=><span key={i} className={['ar-occupied','ar-available','ar-unavailable'][i]} style={{width:`${total?n/total*100:0}%`}}/>)}</div></div>})}</div>:<>
          {spec.columns.length>1&&<div className="mb-3"><Label htmlFor="ar-live-series">Chart measure</Label><Select id="ar-live-series" value={series} onChange={e=>setSeries(Number(e.target.value))}>{spec.columns.map((c,i)=><option key={c} value={i}>{c}</option>)}</Select></div>}
          {!chart.points.some(p=>p.value>0)?<EmptyState title="No recorded activity" description="There are no matching records for this measure and scope."/>:<AnalyticsChart report={chart} live/>}
        </>}
      </Card>
      <Card className="cl-panel ar-summary"><div className="cl-panel-head"><div><p className="cl-kicker">Aggregate details</p><h2>{spec.title}</h2><p>Exact amounts in INR and record counts.</p></div></div><div className="ar-table-wrap"><table className="ar-table"><caption className="sr-only">{spec.title}</caption><thead><tr><th scope="col">Group</th>{spec.columns.map(c=><th scope="col" key={c}>{c}</th>)}</tr></thead><tbody>{data.rows.map(r=><tr key={r.key}><th scope="row">{labelFor(r.label,data.report)}</th>{r.values.map((n,i)=><td key={i}>{reportValue(n,reportUnit(data.report,i))}</td>)}</tr>)}</tbody></table></div><div className="ar-row-cards">{data.rows.map(r=><article key={r.key}><h3>{labelFor(r.label,data.report)}</h3><dl>{r.values.map((n,i)=><div key={i}><dt>{spec.columns[i]}</dt><dd>{reportValue(n,reportUnit(data.report,i))}</dd></div>)}</dl></article>)}</div>{!data.rows.length&&<EmptyState title="No matching groups"/>}</Card>
    </div>
  </>;
}
export function LiveAnalyticsWorkspace({user}:{user:CurrentUser}) {
  const allowed=reportIds.filter(id=>canReadAnalytics(user,id));
  const [category,setCategory]=useState<Category>('financial');
  const [draft,setDraft]=useState<LiveReportQuery>(defaultLiveReport);
  const [query,setQuery]=useState<LiveReportQuery>(defaultLiveReport);
  const [data,setData]=useState<LiveReport|null>(null);
  const [filterOptions,setFilterOptions]=useState<Pick<LiveReport,'hospitals'|'departments'|'hospitalId'>|null>(null);
  const [error,setError]=useState(''); const [formError,setFormError]=useState(''); const [version,setVersion]=useState(0);
  useLayoutEffect(()=>{
    let active=true;setData(null);setError('');
    if(!canReadAnalytics(user,query.report))return;
    void Promise.resolve().then(async()=>{if(!active)return;const result=await authClient().analytics(user,query);if(active){setData(result);setFilterOptions({hospitals:result.hospitals,departments:result.departments,hospitalId:result.hospitalId});}}).catch((failure:unknown)=>{if(active)setError(authErrorMessage(failure));});
    return()=>{active=false;};
  },[user,query,version]);
  if(!allowed.length)return <ErrorState title="Analytics unavailable" description="This account has no reporting grants."/>;
  const reportOptions=allowed.filter(id=>category==='custom'||liveReportSpecs[id].category===category);
  const shownCategories=categories.filter(c=>c.id==='custom'||allowed.some(id=>liveReportSpecs[id].category===c.id));
  const effectiveScope=user.role==='SUPER_ADMIN'?draft.hospitalId??null:user.hospitalId;
  const departments=filterOptions && filterOptions.hospitalId===effectiveScope?filterOptions.departments:[];
  function changeCategory(next:Category) {
    const report=allowed.find(id=>next==='custom'||liveReportSpecs[id].category===next);if(!report)return;
    const nextQuery={...query,report,departmentId:undefined};setCategory(next);setDraft(nextQuery);setQuery(nextQuery);setData(null);setFormError('');
  }
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();const candidate=snapshotReport(draft.report)?{...draft,from:defaultLiveReport().to,to:defaultLiveReport().to}:draft;if(!reportQuery(user,candidate)||candidate.to>defaultLiveReport().to){setFormError('Choose valid filters and a date range of at most 31 days.');return;}setFormError('');setData(null);setQuery({...candidate});
  }
  function reset(){const next={...defaultLiveReport(),report:reportOptions[0]??allowed[0]};setDraft(next);setQuery(next);setData(null);setFormError('');}
  const today=defaultLiveReport().to;
  return <div className="cl-content ar-content">
    <PageHeader title="Analytics & Reports" description="Live, role-authorized aggregate reporting." icon={BarChart3} actions={<Button variant="outline" disabled={!data} onClick={()=>{if(data)download(data);}}><Download/> Export report</Button>}/>
    <nav className="cl-tabs ar-tabs" aria-label="Report categories">{shownCategories.map(c=><Button key={c.id} className="flex-1" variant={category===c.id?'default':'ghost'} aria-pressed={category===c.id} onClick={()=>changeCategory(c.id)}>{c.label}</Button>)}</nav>
    <Card className="ar-filter-card"><form className="ar-filters" onSubmit={submit}>
      {user.role==='SUPER_ADMIN'&&<div className="ar-field"><Label htmlFor="ar-live-hospital">Hospital scope</Label><Select id="ar-live-hospital" value={draft.hospitalId??''} onChange={e=>{const next={...draft,hospitalId:e.target.value||undefined,departmentId:undefined};setDraft(next);}}><option value="">All verified hospitals</option>{filterOptions?.hospitals.map(h=><option key={h.id} value={h.id}>{h.label}</option>)}</Select></div>}
      <div className="ar-field ar-report-select"><Label htmlFor="ar-live-report">Report</Label><Select id="ar-live-report" value={draft.report} onChange={e=>setDraft({...draft,report:e.target.value as LiveReportId,departmentId:undefined})}>{reportOptions.map(id=><option key={id} value={id}>{liveReportSpecs[id].title}</option>)}</Select></div>
      {departmentReport(draft.report)&&effectiveScope&&<div className="ar-field"><Label htmlFor="ar-live-department">Department</Label><Select id="ar-live-department" value={draft.departmentId??''} onChange={e=>setDraft({...draft,departmentId:e.target.value||undefined})}><option value="">All departments</option>{departments.map(d=><option key={d.id} value={d.id}>{d.label}</option>)}</Select></div>}
      {!snapshotReport(draft.report)?<><div className="ar-field"><Label htmlFor="ar-live-from">From</Label><Input id="ar-live-from" type="date" required max={today} value={draft.from} onChange={e=>setDraft({...draft,from:e.target.value})}/></div><div className="ar-field"><Label htmlFor="ar-live-to">To</Label><Input id="ar-live-to" type="date" required max={today} value={draft.to} onChange={e=>setDraft({...draft,to:e.target.value})}/></div></>:<div className="ar-field ar-snapshot-filter"><p className="ar-period-label">Report period</p><span>Current snapshot</span></div>}
      <div className="ar-filter-actions"><Button type="submit"><BarChart3/> Generate report</Button><Button type="button" variant="outline" onClick={reset}>Reset</Button></div>
    </form><p className="ar-filter-note"><Info/> Maximum 31 days, India Standard Time. Choose a hospital and generate once to load its department filters. Capacity reports use current records.</p>{formError&&<p role="alert" className="mt-2 text-sm text-destructive">{formError}</p>}</Card>
    {error?<ErrorState description={error} onRetry={()=>setVersion(n=>n+1)}/>:!data?<Card className="cl-panel"><LoadingState label="Loading authorized report…"/></Card>:<><div className="ar-scope"><ShieldCheck/><div><strong>{data.hospitalId ? data.hospitals.find(h=>h.id===data.hospitalId)?.label??'Your hospital':'All verified hospitals'} · {snapshotReport(data.report)?'Current snapshot':`${data.from} to ${data.to} (IST)`}{data.departmentId?` · ${data.departments.find(d=>d.id===data.departmentId)?.label??'Selected department'}`:''}</strong><p>{liveReportSpecs[data.report].description} Updated {new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}).format(new Date(data.asOf))} IST.</p></div></div><Results key={`${data.report}:${data.asOf}`} data={data}/></>}
  </div>;
}
