'use client';

import type { CurrentUser, GlobalSearchPage, SearchResultType } from '@medcore/types';
import { Search } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useLayoutEffect, useState } from 'react';
import { authClient, authErrorMessage, onAuthChanged } from '../../lib/auth-client';
import { searchLabels, searchQueryString, searchTypes } from '../../lib/global-search';
import { Button } from '../ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../ui/dialog';
import { Input, fieldClassName } from '../ui/input';
import { cn } from '../../lib/utils';

function destination(type: SearchResultType, user: CurrentUser, paths: readonly string[]) {
  const options = type === 'PATIENT' ? ['/patients','/portal'] : type === 'DOCTOR' ? ['/hospital-admin','/appointments','/portal','/hospitals'] : ['/pharmacy','/medical-records'];
  return options.find(path => paths.includes(path) && (path !== '/portal' || user.role === 'PATIENT'));
}
function SearchPanel({user,paths}: {user:CurrentUser; paths:readonly string[]}) {
  const types = searchTypes(user);
  const [selected,setSelected] = useState<SearchResultType>(types[0] ?? 'DOCTOR');
  const type = types.includes(selected) ? selected : types[0];
  const [draft,setDraft] = useState('');
  const [page,setPage] = useState(1);
  const [retry,setRetry] = useState(0);
  const [result,setResult] = useState<GlobalSearchPage|null>(null);
  const [error,setError] = useState('');
  const search=draft.trim();
  const valid = type !== undefined && searchQueryString(user,{type,search,page}) !== null;
  // Clear old results before paint, cancel the debounce and ignore superseded reads.
  useLayoutEffect(() => {
    setResult(null); setError('');
    if (!valid || !type) return;
    let live=true;
    const timeout=window.setTimeout(() => {
      void authClient().globalSearch(user,{type,search,page}).then(data=>{
        if (!live) return;
        if (page>Math.max(1,data.totalPages)) {setPage(Math.max(1,data.totalPages));return;}
        setResult(data);
      }).catch(failure=>{if(live)setError(authErrorMessage(failure));});
    },350);
    return () => {live=false;window.clearTimeout(timeout);};
  },[user,type,search,page,retry,valid]);
  const current=result && result.type===type && result.search===search && result.page===page ? result : null;
  const path = type && destination(type,user,paths);
  return <>
    <DialogTitle>Global search</DialogTitle>
    <DialogDescription>Find permitted patients, doctors and medicines. Results respect your account and hospital.</DialogDescription>
    <div className="relative mt-4">
      <Search className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground" aria-hidden="true" />
      <Input aria-label="Search records" type="search" autoComplete="off" maxLength={120} placeholder="Enter at least 2 characters…" value={draft} onChange={event=>{setDraft(event.target.value);setPage(1);}} className="pl-9" />
    </div>
    <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Search category">
      {types.map(t=><Button key={t} size="sm" variant={type===t?'default':'outline'} aria-pressed={type===t} onClick={()=>{setSelected(t);setPage(1);}}>{searchLabels[t]}</Button>)}
    </div>
    <div className="mt-4 min-h-24" aria-live="polite">
      {!valid ? <p className="py-5 text-center text-sm text-muted-foreground">{search.length<2?'Enter at least 2 characters to search.':'Use a valid search term.'}</p> : error ? <div role="alert" className="space-y-2 rounded-lg border border-border p-3 text-sm"><p>{error}</p><Button size="sm" variant="outline" onClick={()=>setRetry(v=>v+1)}>Retry</Button></div> : !current ? <p role="status" className="py-5 text-center text-sm text-muted-foreground">Searching…</p> : current.rows.length===0 ? <p className="py-5 text-center text-sm text-muted-foreground">No matching {type ? searchLabels[type].toLowerCase() : 'records'} found.</p> : <>
        <ul className="divide-y divide-border rounded-lg border border-border">
          {current.rows.map(row=><li key={row.id} className="min-w-0 px-3 py-2.5"><p className="break-words text-sm font-semibold">{row.name}</p><p className="break-words text-xs text-muted-foreground">{row.detail}</p>{user.role==='SUPER_ADMIN' && <p className="break-all text-xs text-muted-foreground">Hospital: {row.hospitalId}</p>}</li>)}
        </ul>
        <nav aria-label="Search pagination" className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{(page-1)*10+1}–{Math.min(page*10,current.total)} of {current.total}</span>
          <div className="flex items-center gap-2"><Button size="sm" variant="outline" disabled={page<=1} onClick={()=>setPage(p=>p-1)}>Previous</Button><span>Page {page}</span><Button size="sm" variant="outline" disabled={page>=Math.min(current.totalPages,10000)} onClick={()=>setPage(p=>p+1)}>Next</Button></div>
        </nav>
        {path && <div className="mt-4 border-t border-border pt-3"><DialogClose asChild><Button asChild variant="outline" size="sm"><Link href={path} prefetch={false}>Open related workspace</Link></Button></DialogClose></div>}
      </>}
    </div>
  </>;
}
export function GlobalSearch({user,paths}: {user:CurrentUser;paths:readonly string[]}) {
  const [open,setOpen]=useState(false);
  const available=searchTypes(user).length>0;
  // No persisted query/history. Discard sensitive search data on tab departure or session change.
  useEffect(()=>{
    const hide=()=>{if(document.visibilityState==='hidden')setOpen(false);};
    const leave=()=>setOpen(false);
    document.addEventListener('visibilitychange',hide);
    window.addEventListener('pagehide',leave);
    const unsubscribe=onAuthChanged(leave);
    return ()=>{document.removeEventListener('visibilitychange',hide);window.removeEventListener('pagehide',leave);unsubscribe();};
  },[]);
  return <div className="max-w-lg min-w-0 flex-1">
    <Dialog open={open&&available} onOpenChange={setOpen}>
      <DialogTrigger asChild><button type="button" aria-label="Global search" disabled={!available} className={cn(fieldClassName,'flex items-center gap-2 text-left text-muted-foreground')}><Search className="size-4 shrink-0" aria-hidden="true" /><span className="truncate">Search records…</span></button></DialogTrigger>
      {open&&available&&<DialogContent className="max-w-xl"><SearchPanel user={user} paths={paths}/></DialogContent>}
    </Dialog>
  </div>;
}
