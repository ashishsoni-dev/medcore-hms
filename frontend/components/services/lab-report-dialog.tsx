'use client';

import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { CurrentUser, LabOrderListItem, LabOrderPdf, LabReportDetail } from '@medcore/types';
import { authClient, authErrorMessage } from '../../lib/auth-client';
import { canEnterLabResults, canLab, canReviewLabResults } from '../../lib/lab-wire';
import { validateLabResults, validateLabReview } from '../../lib/operations-validation';
import { attachmentFileInfo } from '../../lib/attachment-wire';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from '../ui/dialog';
import { Input, Select } from '../ui/input';
import { ErrorState, LoadingState } from '../shared/states';

/** The selected order and revision are never changed underneath a mounted form. */
export function LabReportDialog({ user, order, close, onBusyChange, onChanged }: { user: CurrentUser; order: LabOrderListItem; close: () => void; onBusyChange: (busy: boolean) => void; onChanged: (message: string, error: string) => void }) {
  const [report, setReport] = useState<LabReportDetail | null>(null), [uploads, setUploads] = useState<LabOrderPdf[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState(''), [loadError, setLoadError] = useState(''), [decision, setDecision] = useState<'approve' | 'reject'>('approve');
  const mounted = useRef(false), pending = useRef(false);
  const uploadInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    let live = true; mounted.current = true;
    setReport(null); setUploads([]); setLoadError('');
    void (async () => {
      const next = await authClient().labReport(user, order);
      const files = canEnterLabResults(user, next) ? await authClient().labUploads(user, order, next) : [];
      if (live) { setReport(next); setUploads(files); }
    })().catch((e: unknown) => { if (live) setLoadError(authErrorMessage(e)); });
    return () => { live = false; mounted.current = false; };
  }, [user, order]);
  async function run(work: () => Promise<void>, mutation: boolean) {
    if (pending.current || !report) return;
    pending.current = true; setBusy(true); onBusyChange(true); setError('');
    try { await work(); }
    catch (e) {
      if (!mounted.current) return;
      const message = authErrorMessage(e);
      if (mutation) onChanged('', `${message} Refresh and review the current order before changing it again.`);
      else setError(message);
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
      // A successful write closes this dialog; the mounted parent must still unlock.
      onBusyChange(false);
    }
  }
  function upload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); if (!report || busy) return;
    const file = uploadInput.current?.files?.[0];
    if (!file || file.type !== 'application/pdf' || !attachmentFileInfo(file.name, file.type, file.size) || new FormData(e.currentTarget).get('confirm') !== 'on') { setError('Select a PDF up to 20 MiB with a supported filename and confirm.'); return; }
    void run(async () => {
      const saved = await authClient().uploadLabPdf(user, order, report, file, true);
      if (!mounted.current) return;
      setUploads(previous => [saved, ...previous.filter(f => f.id !== saved.id)]);
      if (uploadInput.current) uploadInput.current.value = '';
    }, true);
  }
  function submitResults(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); if (!report || busy) return;
    const form = new FormData(e.currentTarget);
    const results = report.tests.map(t => {
      const value = String(form.get(`value-${t.testId}`) ?? '').trim() || null;
      const unit = String(form.get(`unit-${t.testId}`) ?? '').trim() || null;
      const attachmentId = String(form.get(`pdf-${t.testId}`) ?? '');
      return { testId: t.testId, value, unit, ...(attachmentId ? { attachmentId } : {}) };
    });
    const input = { expectedRevision: report.revision, results };
    if (form.get('confirm') !== 'on' || !validateLabResults(input, report, uploads)) { setError('Enter a value or select a PDF for every test. PDF-only rows must have no unit. Confirm the complete revision.'); return; }
    void run(async () => {
      await authClient().submitLabResults(user, order, report, input, uploads, true);
      if (mounted.current) onChanged('Results submitted for senior approval.', '');
    }, true);
  }
  function review(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); if (!report || busy) return;
    const form = new FormData(e.currentTarget), reason = String(form.get('reason') ?? '').trim();
    const input = { expectedRevision: report.revision, approved: decision === 'approve', ...(reason ? { reason } : {}) };
    if (form.get('confirm') !== 'on' || !validateLabReview(input, report)) { setError('Confirm the decision and provide a reason for rejection.'); return; }
    void run(async () => {
      await authClient().reviewLabResults(user, order, report, input, true);
      if (mounted.current) onChanged(input.approved ? 'Report approved; laboratory charges recorded in the draft invoice.' : 'Revision rejected; replacement results are required.', '');
    }, true);
  }
  function download(id?: string, staged?: LabOrderPdf) {
    if (!report) return;
    void run(async () => {
      const blob = id ? await authClient().downloadLabAttachment(user, order, report, id, staged) : await authClient().downloadLabReport(user, order, report);
      if (!mounted.current || document.visibilityState !== 'visible') return;
      const url = URL.createObjectURL(blob), anchor = document.createElement('a');
      anchor.href = url; anchor.download = staged?.fileName ?? (id ? `lab-attachment-${id}.pdf` : `lab-report-${order.id}.pdf`); anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, false);
  }
  const editable = !!report && canEnterLabResults(user, report), reviewable = !!report && canReviewLabResults(user, report);
  return <Dialog open onOpenChange={open => { if (!open && !pending.current) close(); }}><DialogContent className="max-w-3xl"><DialogTitle>Laboratory results &amp; report</DialogTitle><DialogDescription>Inspect the selected order and exact result revision. Only approved reports are released.</DialogDescription>
    {loadError && <ErrorState description={`${loadError} Close and refresh the order queue.`} />}
    {!report && !loadError && <LoadingState label="Loading laboratory report…" />}
    {report && <div className="mt-4 space-y-4 text-sm">
      <div className="rounded-lg border border-border p-3 space-y-1"><p><strong>{report.patientName}</strong> · {report.patientNumber}</p><p>Ordering doctor: {report.doctorName}</p><p className="break-all">Order: {report.id}</p><p>Revision: {report.revision || 'Not submitted'}</p><p>Collected: {report.sampleCollectedAt ? new Date(report.sampleCollectedAt).toLocaleString('en-IN') : 'Not recorded'}</p><p>Approved: {report.approvedAt ? new Date(report.approvedAt).toLocaleString('en-IN') : 'Not approved'}</p></div>
      {report.rejectionReason && <div role="status" className="rounded-lg bg-danger-surface p-3 text-danger"><strong>Rejected revision {report.revision}</strong><p className="break-words">{report.rejectionReason}</p></div>}
      {report.results.length ? <section className="space-y-2"><h3 className="font-semibold">Recorded results</h3>{report.results.map(r => <div key={r.testId} className="space-y-2 rounded-lg border border-border p-3"><div className="flex flex-wrap items-center justify-between gap-2"><strong>{r.testName}</strong><Badge tone={r.abnormal === true ? 'warning' : r.abnormal === false ? 'success' : 'info'}>{r.abnormal === true ? 'Outside range' : r.abnormal === false ? 'Within range' : 'Not evaluated'}</Badge></div><p className="break-words">{r.value === null ? 'See attached PDF' : `${r.value} ${r.unit ?? ''}`}</p><p className="text-muted-foreground">Reference: {r.referenceRange ? `${r.referenceRange.lower ?? 'No lower bound'} to ${r.referenceRange.upper ?? 'No upper bound'} ${r.unit ?? ''}` : 'Not available'}</p>{r.attachmentId && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => download(r.attachmentId)}>Download attached PDF</Button>}</div>)}<p className="text-muted-foreground">Reference flags are not diagnoses.</p></section> : <p className="text-muted-foreground">No result revision has been submitted.</p>}
      {editable && <>
        {canLab(user, 'POST /lab-orders/:id/attachments') && <form onSubmit={upload} className="space-y-2 rounded-lg border border-border p-3"><fieldset disabled={busy || uploads.length >= 30} className="space-y-2"><legend className="font-semibold">Upload private PDF</legend><Input ref={uploadInput} type="file" accept="application/pdf,.pdf" aria-label="PDF attachment" required /><p className="text-muted-foreground">Maximum 20 MiB. Uploads remain private until a submitted revision is approved.</p><label className="flex gap-2"><input type="checkbox" name="confirm" required /> Confirm this PDF belongs to this order.</label><Button type="submit" size="sm">Upload PDF</Button></fieldset></form>}
        {uploads.length > 0 && <section className="space-y-2"><h3 className="font-semibold">Available uploaded PDFs</h3>{uploads.map(f => <div key={f.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2"><span className="break-all">{f.fileName} ({Math.ceil(f.sizeBytes / 1024)} KiB)</span><Button size="sm" variant="outline" disabled={busy} onClick={() => download(f.id, f)}>Download</Button></div>)}</section>}
        <form onSubmit={submitResults} className="space-y-3"><fieldset disabled={busy} className="space-y-3"><legend className="font-semibold">{report.status === 'REJECTED' ? 'Submit replacement revision' : 'Enter complete results'}</legend><p className="text-muted-foreground">Use configured units for numeric tests. Enter a value, choose an uploaded PDF, or both. Rejected PDFs must be uploaded again.</p>{report.tests.map(t => { const previous = report.results.find(r => r.testId === t.testId); return <div key={t.testId} className="space-y-2 rounded-lg border border-border p-3"><strong>{t.name}</strong><label className="block space-y-1">Value<Input name={`value-${t.testId}`} maxLength={500} defaultValue={previous?.value ?? ''} /></label><label className="block space-y-1">Unit (if applicable)<Input name={`unit-${t.testId}`} maxLength={40} defaultValue={previous?.unit ?? ''} /></label><label className="block space-y-1">PDF attachment<Select name={`pdf-${t.testId}`} defaultValue=""><option value="">No PDF</option>{uploads.map(f => <option key={f.id} value={f.id}>{f.fileName} · {f.id.slice(0, 8)}</option>)}</Select></label></div>; })}<label className="flex gap-2"><input type="checkbox" name="confirm" required /> Confirm every test is correct for this order and ready for review.</label><Button type="submit">Submit results for approval</Button></fieldset></form>
      </>}
      {reviewable && <form onSubmit={review} className="space-y-3 rounded-lg border border-border p-3"><fieldset disabled={busy} className="space-y-3"><legend className="font-semibold">Senior review · revision {report.revision}</legend><label className="block space-y-1">Decision<Select value={decision} onChange={e => setDecision(e.target.value === 'reject' ? 'reject' : 'approve')}><option value="approve">Approve and release</option><option value="reject">Reject for replacement</option></Select></label><label className="block space-y-1">{decision === 'reject' ? 'Rejection reason (required)' : 'Review note (optional)'}<Input name="reason" required={decision === 'reject'} maxLength={1000} /></label><p className="text-muted-foreground">Approval releases this exact revision and automatically adds its charges to the draft invoice.</p><label className="flex gap-2"><input type="checkbox" name="confirm" required /> I have reviewed every result and attached PDF for this revision.</label><Button type="submit" variant={decision === 'reject' ? 'outline' : 'default'}>Confirm {decision === 'reject' ? 'rejection' : 'approval'}</Button></fieldset></form>}
      {report.status === 'APPROVED' && <Button disabled={busy} variant="outline" onClick={() => download()}>Download approved report PDF</Button>}
    </div>}
    {error && <p role="alert" className="mt-3 rounded-lg bg-danger-surface p-3 text-sm text-danger">{error}</p>}
    {busy && <p role="status" className="mt-3 text-sm text-muted-foreground">Working…</p>}
    <DialogFooter><Button variant="outline" disabled={busy} onClick={close}>Close</Button></DialogFooter>
  </DialogContent></Dialog>;
}
