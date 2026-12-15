'use client';

import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { FileText, RefreshCw } from 'lucide-react';
import type {
  ApiPage,
  ClinicalNoteInput,
  CurrentUser,
  MedicalRecordDetail,
  MedicalRecordSummary,
  VitalsInput,
  MedicalHistoryInput,
  RecordAttachment,
  MedicationAdministrationInput,
} from '@medcore/types';
import {
  authClient,
  authErrorMessage,
  AuthClientError,
} from '../../lib/auth-client';
import {
  bmiFor,
  noteLabels,
  vitalLabels,
} from '../../lib/record-wire';
import { PageHeader } from '../shared/page-header';
import { EmptyState, ErrorState, LoadingState } from '../shared/states';
import { Card, CardContent } from '../ui/card';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Input, Label, Textarea } from '../ui/input';

import { validateClinicalNote, validateVitals, validateMedicalHistory, validateMedicationNote } from '../../lib/clinical-validation';
import { PrescriptionPanel } from './prescriptions';
import { LabOrdersPanel } from '../services/lab-workspace';
import {
  attachmentFileInfo,
  mayUploadAttachment,
} from '../../lib/attachment-wire';
import {
  mayAddMedicationNote,
} from '../../lib/medication-wire';

const noteKeys = Object.keys(noteLabels) as (keyof ClinicalNoteInput)[];
const vitalKeys = Object.keys(vitalLabels) as (keyof VitalsInput)[];
const date = (v: string) =>
  new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(v));
function Pager({
  page,
  totalPages,
  onChange,
  disabled = false,
}: {
  page: number;
  totalPages: number;
  onChange: (page: number) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      <span>
        Page {page} of {Math.max(1, totalPages)}
      </span>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || page <= 1}
          onClick={() => onChange(page - 1)}
        >
          Previous
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || page >= totalPages}
          onClick={() => onChange(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
function RecordStatus({ record }: { record: MedicalRecordSummary }) {
  return (
    <Badge tone={record.status === 'IN_PROGRESS' ? 'info' : 'success'}>
      {record.status === 'IN_PROGRESS' ? 'In progress' : 'Completed'}
    </Badge>
  );
}
function NoteForm({
  busy,
  onSave,
}: {
  busy: boolean;
  onSave: (input: ClinicalNoteInput) => void;
}) {
  const [error, setError] = useState('');
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget),
      raw: ClinicalNoteInput = {};
    for (const k of noteKeys) {
      const value = String(data.get(k) ?? '').trim();
      if (value) raw[k] = value;
    }
    const body = validateClinicalNote(raw);
    if (!body) {
      setError(
        'Enter at least one valid field. Use an optional uppercase ICD-10 code and keep the total note within the size limit.',
      );
      return;
    }
    setError('');
    onSave(body);
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <h3 className="text-lg font-semibold">
        Add clinical note <Badge>Draft</Badge>
      </h3>
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        {noteKeys.map((k) => (
          <div
            key={k}
            className={
              ['treatmentPlan', 'instructions', 'note'].includes(k)
                ? 'sm:col-span-2'
                : ''
            }
          >
            <Label htmlFor={`emr-note-${k}`}>{noteLabels[k]}</Label>
            {k === 'icd10Code' ? (
              <Input
                id={`emr-note-${k}`}
                name={k}
                maxLength={8}
                placeholder="Optional code"
              />
            ) : (
              <Textarea
                id={`emr-note-${k}`}
                name={k}
                maxLength={2000}
                rows={2}
              />
            )}
          </div>
        ))}
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Saved entries are permanent. Add a new note to correct or supplement an
        earlier entry.
      </p>
      <Button type="submit" disabled={busy}>
        {busy ? 'Saving…' : 'Add clinical note'}
      </Button>
    </form>
  );
}
function VitalsForm({
  busy,
  onSave,
}: {
  busy: boolean;
  onSave: (input: VitalsInput) => void;
}) {
  const [draft, setDraft] = useState<
      Partial<Record<keyof VitalsInput, string>>
    >({}),
    [error, setError] = useState('');
  const raw: VitalsInput = {};
  for (const k of vitalKeys) {
    const value = draft[k];
    if (value?.trim()) raw[k] = Number(value);
  }
  const preview = validateVitals(raw),
    bmi = preview ? bmiFor(preview) : undefined;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!preview) {
          setError(
            'Enter valid measurements, both blood pressure values together, and at most two decimal places.',
          );
          return;
        }
        setError('');
        onSave(preview);
      }}
    >
      <h3 className="text-lg font-semibold">Record vitals</h3>
      <fieldset
        disabled={busy}
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
      >
        {vitalKeys.map((k) => (
          <div key={k}>
            <Label htmlFor={`emr-vital-${k}`}>{vitalLabels[k]}</Label>
            <Input
              id={`emr-vital-${k}`}
              type="number"
              step={
                ['systolic', 'diastolic', 'pulse'].includes(k) ? '1' : '0.01'
              }
              value={draft[k] ?? ''}
              onChange={(e) =>
                setDraft((old) => ({ ...old, [k]: e.target.value }))
              }
            />
          </div>
        ))}
      </fieldset>
      <p className="text-sm">
        BMI preview: <strong>{bmi?.toFixed(2) ?? 'Not calculated'}</strong>
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button disabled={busy} type="submit">
        {busy ? 'Saving…' : 'Save vitals'}
      </Button>
    </form>
  );
}
const historyLabels = {
  ALLERGY: 'Allergy / adverse reaction',
  MEDICATION: 'Medication history',
  VACCINATION: 'Vaccination',
  FAMILY: 'Family history',
} as const;
function HistoryForm({
  busy,
  onSave,
}: {
  busy: boolean;
  onSave: (input: MedicalHistoryInput) => void;
}) {
  const [kind, setKind] = useState<MedicalHistoryInput['kind']>('ALLERGY'),
    [error, setError] = useState('');
  const fields: Record<
    MedicalHistoryInput['kind'],
    [string, string, boolean, boolean?][]
  > = {
    ALLERGY: [
      ['substance', 'Substance / drug', true],
      ['reaction', 'Reaction', true],
    ],
    MEDICATION: [
      ['name', 'Medicine', true],
      ['details', 'Dose / medication details', true],
      ['startedOn', 'Start date', false, true],
      ['endedOn', 'End date (blank if current)', false, true],
    ],
    VACCINATION: [
      ['vaccine', 'Vaccine', true],
      ['date', 'Vaccination date', true, true],
      ['batchNumber', 'Batch number', false],
      ['nextDueDate', 'Next due date', false, true],
    ],
    FAMILY: [
      [
        'condition',
        'Condition (e.g. diabetes, hypertension, cancer, cardiac)',
        true,
      ],
      ['relative', 'Relative', false],
    ],
  };
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget),
      raw: Record<string, unknown> = { kind };
    for (const [k] of fields[kind]) {
      const value = String(data.get(k) ?? '').trim();
      if (value) raw[k] = value;
    }
    const body = validateMedicalHistory(raw);
    if (!body) {
      setError('Enter valid history fields and chronological dates.');
      return;
    }
    setError('');
    onSave(body);
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <h3 className="font-semibold">Add medical history</h3>
      <fieldset disabled={busy} className="space-y-3">
        <Label htmlFor="history-kind">Category</Label>
        <select
          id="history-kind"
          className="w-full rounded-md border border-border bg-card p-2 text-sm"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as MedicalHistoryInput['kind']);
            setError('');
          }}
        >
          {Object.entries(historyLabels).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <div key={kind} className="grid gap-3 sm:grid-cols-2">
          {fields[kind].map(([k, label, required, isDate]) => (
            <div key={k}>
              <Label htmlFor={`history-${k}`}>{label}</Label>
              <Input
                id={`history-${k}`}
                name={k}
                required={required}
                type={isDate ? 'date' : 'text'}
                maxLength={
                  ['reaction', 'details'].includes(k)
                    ? 1000
                    : ['relative', 'batchNumber'].includes(k)
                      ? 100
                      : 160
                }
              />
            </div>
          ))}
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy}>
        Add history entry
      </Button>
    </form>
  );
}
function AttachmentForm({
  busy,
  onSave,
}: {
  busy: boolean;
  onSave: (file: File) => void;
}) {
  const [selected, setSelected] = useState<File | null>(null),
    [error, setError] = useState('');
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (
          !selected ||
          !attachmentFileInfo(selected.name, selected.type, selected.size)
        ) {
          setError(
            'Choose a PDF, PNG or JPEG up to 20 MB with a simple file name.',
          );
          return;
        }
        setError('');
        onSave(selected);
      }}
    >
      <Label htmlFor="record-attachment">Scanned document or image</Label>
      <Input
        id="record-attachment"
        type="file"
        accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
        disabled={busy}
        required
        onChange={(e) => {
          setSelected(e.target.files?.[0] ?? null);
          setError('');
        }}
      />
      <p className="text-xs text-muted-foreground">
        PDF, PNG or JPEG · Maximum 20 MB. Use a simple file name without
        personal details. Files are downloaded, not previewed.
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy || !selected}>
        Upload attachment
      </Button>
    </form>
  );
}
function MedicationForm({
  busy,
  onSave,
}: {
  busy: boolean;
  onSave: (input: MedicationAdministrationInput) => void;
}) {
  const [error, setError] = useState(''),
    [givenNow, setGivenNow] = useState(false);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget),
      local = String(data.get('administeredAt') ?? ''),
      time = givenNow ? new Date() : new Date(local);
    const note = String(data.get('note') ?? '').trim(),
      body = Number.isFinite(time.getTime())
        ? validateMedicationNote({
            medicineName: data.get('medicineName'),
            dose: data.get('dose'),
            administeredAt: time.toISOString(),
            ...(note ? { note } : {}),
          })
        : null;
    if (!body || data.get('confirmed') !== 'on') {
      setError(
        'Enter the actual medicine, dose and time, and confirm the administration.',
      );
      return;
    }
    setError('');
    onSave(body);
  }
  return (
    <form className="space-y-3" onSubmit={submit}>
      <h4 className="font-semibold">Record medication administration</h4>
      <p className="text-xs text-muted-foreground">
        Document medication already given under authorized clinical
        instructions. This is not a prescription and does not change pharmacy
        stock.
      </p>
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="med-admin-name">Medicine given</Label>
          <Input
            id="med-admin-name"
            name="medicineName"
            required
            maxLength={160}
          />
        </div>
        <div>
          <Label htmlFor="med-admin-dose">Actual dose</Label>
          <Input id="med-admin-dose" name="dose" required maxLength={120} />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="med-admin-time">
            Administration date and time (local)
          </Label>
          <Input
            id="med-admin-time"
            name="administeredAt"
            type="datetime-local"
            step="1"
            required={!givenNow}
            disabled={givenNow || busy}
          />
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={givenNow}
              onChange={(e) => setGivenNow(e.target.checked)}
              className="accent-primary"
            />{' '}
            Given now (use current time)
          </label>
          <p className="text-xs text-muted-foreground">
            Enter the actual administration time during this encounter. The
            server validates its chronology.
          </p>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="med-admin-note">Administration note (optional)</Label>
          <Textarea id="med-admin-note" name="note" maxLength={2000} rows={3} />
        </div>
        <label className="flex items-start gap-2 text-sm sm:col-span-2">
          <input
            type="checkbox"
            name="confirmed"
            required
            className="mt-1 accent-primary"
          />{' '}
          I confirm this medicine and dose were administered to the selected
          patient.
        </label>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy}>
        {busy ? 'Saving…' : 'Save administration note'}
      </Button>
    </form>
  );
}
function Detail({
  user,
  patientId,
  id,
}: {
  user: CurrentUser;
  patientId: string;
  id: string;
}) {
  const [detail, setDetail] = useState<MedicalRecordDetail | null>(null),
    [notesPage, setNotesPage] = useState(1),
    [vitalsPage, setVitalsPage] = useState(1),
    [historyPage, setHistoryPage] = useState(1),
    [attachmentsPage, setAttachmentsPage] = useState(1),
    [medicationPage, setMedicationPage] = useState(1),
    [epoch, setEpoch] = useState(0);
  const [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [writeError, setWriteError] = useState(''),
    [busy, setBusy] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [formEpoch, setFormEpoch] = useState(0),
    [confirmRelease, setConfirmRelease] = useState(false);
  const saving = useRef(false),
    mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    let live = true;
    setDetail(null);
    setError('');
    void Promise.resolve()
      .then(() =>
        authClient().medicalRecord(
          user,
          patientId,
          id,
          notesPage,
          vitalsPage,
          historyPage,
          attachmentsPage,
          medicationPage,
        ),
      )
      .then((next) => {
        if (live) setDetail(next);
      })
      .catch((e: unknown) => {
        if (live) setError(authErrorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [
    user,
    patientId,
    id,
    notesPage,
    vitalsPage,
    historyPage,
    attachmentsPage,
    medicationPage,
    epoch,
  ]);
  function refresh() {
    setUncertain(false);
    setWriteError('');
    setEpoch((n) => n + 1);
  }
  async function save(
    kind:
      'note' | 'vitals' | 'history' | 'attachment' | 'medication' | 'release',
    input?:
      | ClinicalNoteInput
      | VitalsInput
      | MedicalHistoryInput
      | MedicationAdministrationInput
      | File,
  ) {
    if (!detail || saving.current || uncertain) return;
    saving.current = true;
    setBusy(true);
    setWriteError('');
    setNotice('');
    try {
      if (kind === 'note')
        await authClient().addClinicalNote(
          user,
          detail,
          input as ClinicalNoteInput,
        );
      else if (kind === 'vitals')
        await authClient().addVitals(user, detail, input as VitalsInput);
      else if (kind === 'history')
        await authClient().addMedicalHistory(
          user,
          detail,
          input as MedicalHistoryInput,
        );
      else if (kind === 'attachment')
        await authClient().uploadMedicalAttachment(user, detail, input as File);
      else if (kind === 'medication')
        await authClient().addMedicationNote(
          user,
          detail,
          input as MedicationAdministrationInput,
        );
      else await authClient().releaseMedicalRecord(user, detail);
      setConfirmRelease(false);
      setFormEpoch((n) => n + 1);
      setNotice(
        kind === 'note'
          ? 'Clinical note saved.'
          : kind === 'vitals'
            ? 'Vitals recorded.'
            : kind === 'history'
              ? 'History entry saved.'
              : kind === 'attachment'
                ? 'Attachment saved.'
                : kind === 'medication'
                  ? 'Medication administration recorded.'
                  : 'Record released to the patient.',
      );
      setNotesPage(1);
      setVitalsPage(1);
      setHistoryPage(1);
      setAttachmentsPage(1);
      setMedicationPage(1);
      setEpoch((n) => n + 1);
    } catch (e) {
      const unknown =
        !(e instanceof AuthClientError) ||
        e.status >= 500 ||
        e.code === 'SESSION_CHANGED';
      setWriteError(
        unknown
          ? 'The write could not be confirmed. Reload the record and review saved entries before submitting again.'
          : authErrorMessage(e),
      );
      if (
        unknown ||
        (e instanceof AuthClientError && [403, 404, 409].includes(e.status))
      )
        setUncertain(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  async function download(file: RecordAttachment) {
    if (!detail || saving.current) return;
    saving.current = true;
    setBusy(true);
    setWriteError('');
    try {
      const blob = await authClient().downloadMedicalAttachment(
        user,
        detail,
        file,
      );
      if (!mounted.current || document.visibilityState !== 'visible') return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.fileName;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      if (mounted.current) setWriteError(authErrorMessage(e));
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  if (error) return <ErrorState description={error} onRetry={refresh} />;
  if (!detail) return <LoadingState label="Loading encounter record…" />;
  const latest = vitalsPage === 1 ? detail.vitals.data[0] : undefined;
  const metrics = [
    [
      'Blood pressure',
      latest?.systolic !== undefined && latest.diastolic !== undefined
        ? `${latest.systolic}/${latest.diastolic} mmHg`
        : '—',
    ],
    ['Pulse', latest?.pulse !== undefined ? `${latest.pulse} bpm` : '—'],
    [
      'Temperature',
      latest?.temperatureC !== undefined ? `${latest.temperatureC} °C` : '—',
    ],
    ['SpO₂', latest?.spo2 !== undefined ? `${latest.spo2}%` : '—'],
    ['Height', latest?.heightCm !== undefined ? `${latest.heightCm} cm` : '—'],
    ['Weight', latest?.weightKg !== undefined ? `${latest.weightKg} kg` : '—'],
    ['BMI', latest?.bmi?.toFixed(2) ?? '—'],
  ];
  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-bold">{detail.patientName}</h2>
              <p className="text-sm text-muted-foreground">
                UHID: {detail.patientNumber} · {detail.doctorName}
              </p>
              <p className="text-xs text-muted-foreground">
                Encounter {detail.appointmentId.slice(0, 8)} ·{' '}
                {date(detail.createdAt)}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <RecordStatus record={detail} />
              {detail.releasedAt ? (
                <Badge tone="success">Released</Badge>
              ) : (
                detail.canRelease &&
                !uncertain && (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => setConfirmRelease(true)}
                  >
                    Release to patient
                  </Button>
                )
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={refresh}
              >
                <RefreshCw /> Reload record
              </Button>
            </div>
          </div>
          <div className="grid gap-2 rounded-lg bg-accent p-3 sm:grid-cols-4 xl:grid-cols-7">
            {metrics.map(([label, value]) => (
              <div key={label}>
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="font-semibold">{value}</p>
              </div>
            ))}
          </div>
          {vitalsPage > 1 && (
            <p className="text-xs text-muted-foreground">
              Return to page 1 of vitals for the latest measurements.
            </p>
          )}
        </CardContent>
      </Card>
      {confirmRelease && detail.canRelease && !uncertain && (
        <Card>
          <CardContent className="space-y-2">
            <h3 className="font-semibold">Release completed encounter?</h3>
            <p className="text-sm text-muted-foreground">
              The patient will be able to view this encounter, its linked
              history, medication administration notes and attachments. Release
              cannot be undone.
            </p>
            <div className="flex gap-2">
              <Button disabled={busy} onClick={() => void save('release')}>
                Confirm release
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setConfirmRelease(false)}
              >
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      {notice && (
        <p
          className="rounded-lg bg-success-surface p-3 text-sm text-success"
          role="status"
        >
          {notice}
        </p>
      )}
      {writeError && (
        <p
          className="rounded-lg bg-danger-surface p-3 text-sm text-destructive"
          role="alert"
        >
          {writeError}
        </p>
      )}
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardContent className="space-y-4">
            {detail.canAddNotes && !uncertain && (
              <NoteForm
                key={`note-${formEpoch}`}
                busy={busy}
                onSave={(input) => void save('note', input)}
              />
            )}
            <h3 className="text-lg font-semibold">Saved clinical notes</h3>
            {detail.notes.data.length ? (
              detail.notes.data.map((n) => (
                <article
                  key={n.id}
                  className="space-y-2 rounded-lg border border-border p-3"
                >
                  <p className="text-xs text-muted-foreground">
                    {date(n.createdAt)}
                  </p>
                  {noteKeys.map((k) =>
                    n[k] !== undefined ? (
                      <div key={k}>
                        <p className="text-xs font-semibold">{noteLabels[k]}</p>
                        <p className="whitespace-pre-wrap break-words text-sm">
                          {n[k]}
                        </p>
                      </div>
                    ) : null,
                  )}
                </article>
              ))
            ) : (
              <p className="text-sm text-muted-foreground">
                No notes on this page.
              </p>
            )}
            <Pager
              page={notesPage}
              totalPages={detail.notes.meta.totalPages}
              onChange={setNotesPage}
              disabled={busy}
            />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="space-y-4">
            {detail.canAddVitals && !uncertain && (
              <VitalsForm
                key={`vitals-${formEpoch}`}
                busy={busy}
                onSave={(input) => void save('vitals', input)}
              />
            )}
            <h3 className="text-lg font-semibold">Vitals history</h3>
            {detail.vitals.data.length ? (
              detail.vitals.data.map((v) => (
                <article
                  key={v.id}
                  className="space-y-2 rounded-lg border border-border p-3"
                >
                  <p className="text-xs text-muted-foreground">
                    {date(v.recordedAt)}
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {vitalKeys.map((k) =>
                      v[k] !== undefined ? (
                        <div key={k}>
                          <p className="text-xs text-muted-foreground">
                            {vitalLabels[k]}
                          </p>
                          <p className="text-sm font-semibold">{v[k]}</p>
                        </div>
                      ) : null,
                    )}
                    {v.bmi !== undefined && (
                      <div>
                        <p className="text-xs text-muted-foreground">BMI</p>
                        <p className="font-semibold">{v.bmi.toFixed(2)}</p>
                      </div>
                    )}
                  </div>
                </article>
              ))
            ) : (
              <p className="text-sm text-muted-foreground">
                No observations on this page.
              </p>
            )}
            <Pager
              page={vitalsPage}
              totalPages={detail.vitals.meta.totalPages}
              onChange={setVitalsPage}
              disabled={busy}
            />
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardContent className="space-y-4">
          <h3 className="text-lg font-semibold">
            Medication administration history
          </h3>
          {mayAddMedicationNote(user, detail) && !uncertain && (
            <MedicationForm
              key={`medication-${formEpoch}`}
              busy={busy}
              onSave={(input) => void save('medication', input)}
            />
          )}
          <p className="text-xs text-muted-foreground">
            Saved administration entries are permanent. Add a new entry to
            document additional care; do not repeat an uncertain submission.
          </p>
          {detail.medicationNotes?.data.length ? (
            detail.medicationNotes.data.map((entry) => (
              <article
                key={entry.id}
                className="space-y-1 rounded-lg border border-border p-3"
              >
                <p className="text-xs text-muted-foreground">
                  Given {date(entry.administeredAt)} · Recorded{' '}
                  {date(entry.createdAt)}
                </p>
                <p className="text-xs text-muted-foreground">
                  Documented by {entry.administeredByName}
                </p>
                <p className="font-semibold">{entry.medicineName}</p>
                <p className="text-sm">Documented dose: {entry.dose}</p>
                {entry.note && (
                  <p className="whitespace-pre-wrap break-words text-sm">
                    {entry.note}
                  </p>
                )}
                {entry.prescriptionItemId && (
                  <p className="text-xs text-muted-foreground">
                    Linked prescription item
                  </p>
                )}
              </article>
            ))
          ) : (
            <p className="text-sm text-muted-foreground">
              No medication administration entries on this page.
            </p>
          )}
          <Pager
            page={medicationPage}
            totalPages={detail.medicationNotes?.meta.totalPages ?? 0}
            onChange={setMedicationPage}
            disabled={busy}
          />
        </CardContent>
      </Card>
      <Card>
        <CardContent className="space-y-3">
          <h3 className="text-lg font-semibold">Attachments</h3>
          {mayUploadAttachment(user, detail) && !uncertain && (
            <AttachmentForm
              key={`attachment-${formEpoch}`}
              busy={busy}
              onSave={(file) => void save('attachment', file)}
            />
          )}
          {detail.attachments?.data.length ? (
            detail.attachments.data.map((file) => (
              <div
                key={file.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3"
              >
                <div className="min-w-0">
                  <p className="break-all text-sm font-semibold">
                    {file.fileName}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {(file.sizeBytes / 1024).toFixed(1)} KB ·{' '}
                    {date(file.createdAt)}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void download(file)}
                >
                  Download
                </Button>
              </div>
            ))
          ) : (
            <p className="text-sm text-muted-foreground">
              No attachments on this page.
            </p>
          )}
          <Pager
            page={attachmentsPage}
            totalPages={detail.attachments?.meta.totalPages ?? 0}
            onChange={setAttachmentsPage}
            disabled={busy}
          />
        </CardContent>
      </Card>
      <Card>
        <CardContent className="space-y-3">
          <h3 className="text-lg font-semibold">Medical history</h3>
          <p className="text-xs text-muted-foreground">
            {user.role === 'PATIENT'
              ? 'History documented in this released encounter.'
              : 'Current care assignments can review patient-wide history; otherwise only the selected encounter is shown.'}
          </p>
          {detail.canAddHistory && !uncertain && (
            <HistoryForm
              key={`history-${formEpoch}`}
              busy={busy}
              onSave={(input) => void save('history', input)}
            />
          )}
          <div className="grid gap-3 md:grid-cols-2">
            {detail.history?.data.map((h) => (
              <article
                key={h.id}
                className="space-y-1 rounded-lg border border-border p-3"
              >
                <p className="text-xs text-muted-foreground">
                  {historyLabels[h.kind]} · {date(h.createdAt)}
                </p>
                {h.kind === 'ALLERGY' ? (
                  <>
                    <p className="font-semibold">{h.substance}</p>
                    <p className="text-sm">{h.reaction}</p>
                  </>
                ) : h.kind === 'MEDICATION' ? (
                  <>
                    <p className="font-semibold">{h.name}</p>
                    <p className="text-sm">{h.details}</p>
                    <p className="text-xs">
                      {h.startedOn ?? 'Start unknown'} ·{' '}
                      {h.endedOn
                        ? `Ended ${h.endedOn}`
                        : 'No end date recorded'}
                    </p>
                  </>
                ) : h.kind === 'VACCINATION' ? (
                  <>
                    <p className="font-semibold">{h.vaccine}</p>
                    <p className="text-sm">
                      {h.date} · Batch {h.batchNumber ?? 'Not recorded'}
                    </p>
                    <p className="text-sm">
                      Next due: {h.nextDueDate ?? 'Not recorded'}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="font-semibold">{h.condition}</p>
                    <p className="text-sm">
                      {h.relative ?? 'Relative not recorded'}
                    </p>
                  </>
                )}
              </article>
            ))}
          </div>
          {!detail.history?.data.length && (
            <p className="text-sm text-muted-foreground">
              No history entries on this page.
            </p>
          )}
          <Pager
            page={historyPage}
            totalPages={detail.history?.meta.totalPages ?? 0}
            onChange={setHistoryPage}
            disabled={busy}
          />
        </CardContent>
      </Card>
      {user.role !== 'NURSE' &&
        (user.role === 'PATIENT' || detail.doctorId === user.doctorId) && (
          <>
            <PrescriptionPanel key={detail.id} user={user} record={detail} />
            {user.role === 'DOCTOR' && user.permissions.includes('GET /lab-orders') && (
              <LabOrdersPanel key={`labs-${detail.id}`} user={user} record={detail} />
            )}
          </>
        )}
    </div>
  );
}
export function MedicalRecordTimeline({
  user,
  patientId,
}: {
  user: CurrentUser;
  patientId: string;
}) {
  const [page, setPage] = useState(1),
    [epoch, setEpoch] = useState(0),
    [data, setData] = useState<ApiPage<MedicalRecordSummary> | null>(null),
    [selected, setSelected] = useState(''),
    [error, setError] = useState('');
  useLayoutEffect(() => {
    let live = true;
    setData(null);
    setSelected('');
    setError('');
    void Promise.resolve()
      .then(() => authClient().medicalRecords(user, patientId, page))
      .then((next) => {
        if (live) {
          setData(next);
          setSelected(next.data[0]?.id ?? '');
        }
      })
      .catch((e: unknown) => {
        if (live) setError(authErrorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [user, patientId, page, epoch]);
  return (
    <section className="space-y-4">
      <Card>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">
              {user.role === 'PATIENT'
                ? 'My released medical records'
                : 'Encounter timeline'}
            </h2>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEpoch((n) => n + 1)}
            >
              <RefreshCw /> Refresh timeline
            </Button>
          </div>
          {error ? (
            <ErrorState
              description={error}
              onRetry={() => setEpoch((n) => n + 1)}
            />
          ) : !data ? (
            <LoadingState label="Loading medical records…" />
          ) : (
            <>
              {data.data.length ? (
                <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                  {data.data.map((r) => (
                    <button
                      type="button"
                      aria-pressed={r.id === selected}
                      key={r.id}
                      onClick={() => setSelected(r.id)}
                      className={`space-y-1 rounded-lg border p-3 text-left hover:border-primary ${selected === r.id ? 'border-primary bg-accent' : 'border-border bg-card'}`}
                    >
                      <p className="font-semibold">{date(r.createdAt)}</p>
                      <p className="text-sm">{r.doctorName}</p>
                      <RecordStatus record={r} />
                    </button>
                  ))}
                </div>
              ) : (
                <EmptyState
                  title="No accessible records"
                  description={
                    user.role === 'PATIENT'
                      ? 'Only released completed records are visible here.'
                      : 'No medical records are available for this patient.'
                  }
                />
              )}
              <Pager
                page={page}
                totalPages={data.meta.totalPages}
                onChange={setPage}
              />
            </>
          )}
        </CardContent>
      </Card>
      {data?.data.some((r) => r.id === selected) && (
        <Detail
          key={`${patientId}:${selected}:${epoch}`}
          user={user}
          patientId={patientId}
          id={selected}
        />
      )}
    </section>
  );
}
interface PatientChoice {
  id: string;
  name: string;
  patientNumber: string;
}
export function MedicalRecordsWorkspace({ user }: { user: CurrentUser }) {
  const [mode, setMode] = useState<'assigned' | 'history'>('assigned'),
    [page, setPage] = useState(1),
    [draft, setDraft] = useState(''),
    [search, setSearch] = useState(''),
    [epoch, setEpoch] = useState(0),
    [rows, setRows] = useState<PatientChoice[] | null>(null),
    [pages, setPages] = useState(0),
    [selected, setSelected] = useState(''),
    [error, setError] = useState('');
  useLayoutEffect(() => {
    let live = true;
    setRows(null);
    setSelected('');
    setError('');
    void Promise.resolve()
      .then(async () => {
        const client = authClient();
        if (mode === 'history' && user.role === 'DOCTOR') {
          const result = await client.appointments(user, page, {
            search,
            status: 'COMPLETED',
          });
          return {
            items: [
              ...new Map(
                result.items.map((a) => [
                  a.patientId,
                  {
                    id: a.patientId,
                    name: a.patientName,
                    patientNumber: a.patientNumber,
                  },
                ]),
              ).values(),
            ],
            totalPages: result.totalPages,
          };
        }
        return client.patients(user, page, search);
      })
      .then((result) => {
        if (live) {
          setRows(result.items);
          setPages(result.totalPages);
        }
      })
      .catch((e: unknown) => {
        if (live) setError(authErrorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [user, mode, page, search, epoch]);
  return (
    <div className="space-y-4">
      <PageHeader
        title="EMR & Prescriptions"
        description="Document the current patient encounter and review authorized clinical history."
        icon={FileText}
      />
      <Card>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={mode === 'assigned' ? 'default' : 'outline'}
              onClick={() => {
                setMode('assigned');
                setPage(1);
              }}
            >
              Assigned patients
            </Button>
            {user.role === 'DOCTOR' && (
              <Button
                variant={mode === 'history' ? 'default' : 'outline'}
                onClick={() => {
                  setMode('history');
                  setPage(1);
                }}
              >
                My completed encounters
              </Button>
            )}
          </div>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setSearch(draft.trim());
              setPage(1);
            }}
          >
            <div className="min-w-48 flex-1">
              <Label htmlFor="emr-patient-search">
                Search authorized patients
              </Label>
              <Input
                id="emr-patient-search"
                placeholder="Name or UHID"
                maxLength={120}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
            </div>
            <Button type="submit">Search</Button>
            <Button
              variant="outline"
              type="button"
              onClick={() => setEpoch((n) => n + 1)}
            >
              <RefreshCw /> Refresh
            </Button>
          </form>
          {mode === 'history' && (
            <p className="text-xs text-muted-foreground">
              Patient choices are grouped from your completed appointments on
              the current page.
            </p>
          )}
          {error ? (
            <ErrorState
              description={error}
              onRetry={() => setEpoch((n) => n + 1)}
            />
          ) : !rows ? (
            <LoadingState label="Loading authorized patients…" />
          ) : (
            <>
              {rows.length ? (
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {rows.map((p) => (
                    <button
                      type="button"
                      key={p.id}
                      aria-pressed={p.id === selected}
                      onClick={() => setSelected(p.id)}
                      className={`space-y-1 rounded-lg border p-3 text-left hover:border-primary ${p.id === selected ? 'border-primary bg-accent' : 'border-border bg-card'}`}
                    >
                      <p className="font-semibold">{p.name}</p>
                      <p className="text-xs text-muted-foreground">
                        UHID: {p.patientNumber}
                      </p>
                    </button>
                  ))}
                </div>
              ) : (
                <EmptyState
                  title="No patients found"
                  description="Only currently assigned patients or your completed encounters are listed."
                />
              )}
              <Pager page={page} totalPages={pages} onChange={setPage} />
            </>
          )}
        </CardContent>
      </Card>
      {selected && (
        <MedicalRecordTimeline
          key={selected}
          user={user}
          patientId={selected}
        />
      )}
    </div>
  );
}
