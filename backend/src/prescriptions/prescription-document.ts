import type { Prescription } from '@medcore/types';
import { isAuthId } from '../auth/auth-secrets';
import { prescriptionInput } from './prescription-policy';

export const MAX_PRESCRIPTION_PDF_BYTES = 8 * 1024 * 1024;
export interface PrescriptionDocument {
  version: 1;
  id: string;
  hospitalId: string;
  medicalRecordId: string;
  patientId: string;
  doctorId: string;
  signatureId: string;
  signatureDigest: string;
  hospitalName: string;
  hospitalAddress: string | null;
  timeZone: string;
  patientName: string;
  patientNumber: string;
  doctorName: string;
  specialisation: string;
  licenseNumber: string | null;
  issuedAt: string;
  signedAt: string;
  items: Prescription['items'];
}
type DocumentIdentity = Pick<
  PrescriptionDocument,
  | 'id'
  | 'hospitalId'
  | 'medicalRecordId'
  | 'patientId'
  | 'doctorId'
  | 'signatureId'
  | 'issuedAt'
  | 'signedAt'
>;
function text(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= max &&
    value.trim().length > 0 &&
    !Array.from(value).some((c) => {
      const n = c.charCodeAt(0);
      return n < 32 || (n >= 127 && n <= 159);
    })
  );
}
function iso(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}
export function parseDocument(
  raw: unknown,
  expected: DocumentIdentity,
): PrescriptionDocument | null {
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > 64000)
    return null;
  try {
    const doc = JSON.parse(raw) as PrescriptionDocument;
    if (
      !doc ||
      doc.version !== 1 ||
      ![
        'id',
        'hospitalId',
        'medicalRecordId',
        'patientId',
        'doctorId',
        'signatureId',
      ].every((k) => isAuthId(doc[k as keyof DocumentIdentity])) ||
      !Object.entries(expected).every(
        ([k, v]) => doc[k as keyof DocumentIdentity] === v,
      ) ||
      !iso(doc.issuedAt) ||
      !iso(doc.signedAt) ||
      doc.signedAt < doc.issuedAt ||
      typeof doc.signatureDigest !== 'string' ||
      !/^[0-9a-f]{64}$/.test(doc.signatureDigest)
    )
      return null;
    if (
      !text(doc.hospitalName, 200) ||
      (doc.hospitalAddress !== null && !text(doc.hospitalAddress, 1500)) ||
      !text(doc.patientName, 200) ||
      !text(doc.patientNumber, 120) ||
      !text(doc.doctorName, 200) ||
      !text(doc.specialisation, 200) ||
      (doc.licenseNumber !== null && !text(doc.licenseNumber, 200)) ||
      !text(doc.timeZone, 120)
    )
      return null;
    new Intl.DateTimeFormat('en-IN', { timeZone: doc.timeZone });
    if (!Array.isArray(doc.items)) return null;
    const body = prescriptionInput({
      medicalRecordId: doc.medicalRecordId,
      items: doc.items.map(
        ({
          medicineId,
          form,
          dosage,
          frequency,
          durationDays,
          authorizedQuantity,
          instructions,
        }) => ({
          medicineId,
          form,
          dosage,
          frequency,
          durationDays,
          ...(authorizedQuantity !== undefined ? { authorizedQuantity } : {}),
          ...(instructions !== undefined ? { instructions } : {}),
        }),
      ),
    }, true);
    if (
      !body ||
      !doc.items.every(
        (i) =>
          text(i.medicineName, 200) &&
          (i.strength === undefined || text(i.strength, 120)),
      )
    )
      return null;
    return {
      version: 1,
      id: doc.id,
      hospitalId: doc.hospitalId,
      medicalRecordId: doc.medicalRecordId,
      patientId: doc.patientId,
      doctorId: doc.doctorId,
      signatureId: doc.signatureId,
      signatureDigest: doc.signatureDigest,
      hospitalName: doc.hospitalName,
      hospitalAddress: doc.hospitalAddress,
      timeZone: doc.timeZone,
      patientName: doc.patientName,
      patientNumber: doc.patientNumber,
      doctorName: doc.doctorName,
      specialisation: doc.specialisation,
      licenseNumber: doc.licenseNumber,
      issuedAt: doc.issuedAt,
      signedAt: doc.signedAt,
      items: body.items.map((i, n) => ({
        ...i,
        medicineName: doc.items[n].medicineName,
        ...(doc.items[n].strength ? { strength: doc.items[n].strength } : {}),
      })),
    };
  } catch {
    return null;
  }
}
function escape(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        ch
      ]!,
  );
}
export function prescriptionHtml(
  doc: PrescriptionDocument,
  signature: Buffer,
): string {
  const e = escape;
  const date = new Intl.DateTimeFormat('en-IN', {
    timeZone: doc.timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(doc.signedAt));
  const rows = doc.items
    .map(
      (item, n) =>
        `<tr><td>${n + 1}</td><td><strong>${e(item.medicineName)}</strong><div class="sub">${e(item.strength ?? '')} ${e(item.form)}</div></td><td>${e(item.dosage)}</td><td>${e(item.frequency)}</td><td>${item.durationDays}</td><td>${item.authorizedQuantity === undefined ? '' : `<strong>Authorized units: ${item.authorizedQuantity}</strong><br>`}${e(item.instructions ?? '—')}</td></tr>`,
    )
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Prescription</title><style>
    @page { size: A4; margin: 15mm 14mm 17mm; }
    * { box-sizing: border-box; } body { margin: 0; color: #15363a; font: 10.5pt Arial, sans-serif; line-height: 1.45; -webkit-print-color-adjust: exact; print-color-adjust: exact; overflow-wrap: anywhere; }
    header { border-top: 5px solid #087f79; border-bottom: 1px solid #d2e4e1; padding: 13px 0 15px; }
    h1 { font-size: 22pt; margin: 0 0 4px; color: #066e69; line-height: 1.2; } h2 { margin: 15px 0 9px; font-size: 15pt; }
    .sub { color: #53696b; font-size: 9pt; } .meta { padding: 12px 15px; background: #eef7f5; border: 1px solid #d2e4e1; margin: 14px 0; display:grid; grid-template-columns: 1fr 1fr; gap: 9px 22px; break-inside: avoid; }
    .label { font-size: 8.5pt; color: #53696b; display:block; } .name { font-size: 12pt; font-weight:bold; } table { border-collapse:collapse; width:100%; table-layout:fixed; font-size:9.5pt; } th { background:#087f79;color:white;text-align:left; } th,td { padding:8px 6px; border-bottom:1px solid #d2e4e1; vertical-align:middle; overflow-wrap:anywhere; } thead { display:table-header-group; } tr { break-inside:avoid; } tbody tr:nth-child(even){background:#f4f9f8;} th:nth-child(1){width:6%;} th:nth-child(2){width:24%;} th:nth-child(3){width:18%;} th:nth-child(4){width:13%;} th:nth-child(5){width:9%;} th:nth-child(6){width:30%;} th:nth-child(1),td:nth-child(1),th:nth-child(4),td:nth-child(4),th:nth-child(5),td:nth-child(5){text-align:center;}
    .sign { margin-top:24px; border-top:1px solid #d2e4e1; padding-top:13px; break-inside:avoid; } .sign img { display:block; max-width:180px; max-height:70px; object-fit:contain; margin:4px 0; } .foot{font-size:8.5pt;color:#53696b;margin-top:12px;border-top:1px solid #d2e4e1;padding-top:8px;break-inside:avoid;}
  </style></head><body><header><h1>${e(doc.hospitalName)}</h1>${doc.hospitalAddress ? `<div>${e(doc.hospitalAddress)}</div>` : ''}<div class="sub">MedCore HMS · Clinical prescription</div></header><h2>Prescription</h2><div class="sub">Reference: ${e(doc.id)}<br>Issued ${e(date)} (${e(doc.timeZone)})</div><section class="meta"><div><span class="label">Patient</span><span class="name">${e(doc.patientName)}</span><div>UHID: ${e(doc.patientNumber)}</div></div><div><span class="label">Treating doctor</span><span class="name">${e(doc.doctorName)}</span><div>${e(doc.specialisation)}</div>${doc.licenseNumber ? `<div>Registration: ${e(doc.licenseNumber)}</div>` : ''}</div></section><table><thead><tr><th>#</th><th>Medicine / form</th><th>Dosage</th><th>Frequency</th><th>Days</th><th>Special instructions</th></tr></thead><tbody>${rows}</tbody></table><div class="sign"><span class="label">Authorized visual signature</span><img alt="Doctor signature" src="data:image/png;base64,${signature.toString('base64')}"><strong>${e(doc.doctorName)}</strong>${doc.licenseNumber ? `<div class="sub">Registration: ${e(doc.licenseNumber)}</div>` : ''}</div><div class="foot">Generated from the signed encounter snapshot. Stored visual signature; not a certified cryptographic signature.</div></body></html>`;
}
