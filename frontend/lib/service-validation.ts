import {
  batches,
  medicineCatalogue,
  planFifo,
  referenceRange,
  type ServiceAction,
} from '../constants/service-preview.ts';
import { demoDate } from '../constants/clinical-preview.ts';
export type PreviewFile = { name: string; type: string; size: number };
const number = (s: string | undefined) => (s?.trim() ? Number(s) : NaN);
const validDate = (s: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  !Number.isNaN(Date.parse(s)) &&
  new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
export function reviewServiceAction(
  action: ServiceAction,
  values: Record<string, string>,
  file?: PreviewFile,
): { error: string | null; message?: string } {
  const fail = (error: string) => ({ error });
  for (const f of action.fields) {
    const v = values[f.key]?.trim() ?? '';
    if (f.type === 'file') continue;
    if (!v && !f.optional) return fail(`${f.label} is required.`);
    if (!v) continue;
    if (f.type === 'select' && !f.options?.includes(v))
      return fail(`Select a valid ${f.label.toLowerCase()}.`);
    if (
      f.type === 'number' &&
      (!Number.isFinite(number(v)) ||
        number(v) < (f.min ?? 0) ||
        (f.step === 1 && !Number.isSafeInteger(number(v))))
    )
      return fail(`Enter a valid ${f.label.toLowerCase()}.`);
    if (v.length > 1000) return fail(`${f.label} is too long.`);
  }
  if (
    file &&
    file.size > 0 &&
    (!/\.pdf$/i.test(file.name) ||
      file.type !== 'application/pdf' ||
      file.size > 20 * 1024 * 1024)
  )
    return fail('Choose a PDF no larger than 20 MB.');
  if (action.kind === 'lab-results') {
    const params = action.testParams ?? [],
      entered = params.filter((p) => values[p.key]?.trim());
    if (!entered.length && !(file && file.size > 0))
      return fail('Enter at least one fictional result or select a PDF.');
    if (
      values.intent === 'Submit for review' &&
      entered.length !== params.length &&
      !(file && file.size > 0)
    )
      return fail(
        'Complete all structured results or attach a report before submitting for review.',
      );
    const flags = entered
      .map((x) => {
        const r = referenceRange(x.parameter, x.sex),
          v = number(values[x.key]);
        return v < r.lower || v > r.upper
          ? `${x.parameter.name}: ${v < r.lower ? 'Low' : 'High'}`
          : null;
      })
      .filter(Boolean);
    return {
      error: null,
      message: flags.length
        ? `Illustrative flags: ${flags.join('; ')}. Not clinical interpretation.`
        : 'No out-of-range flags among the entered example values.',
    };
  }
  if (
    action.id === 'review' &&
    values.decision === 'Reject' &&
    !values.reason?.trim()
  )
    return fail('A rejection requires a review note.');
  if (action.kind === 'test' && number(values.lower) > number(values.upper))
    return fail('Lower bound must not exceed upper bound.');
  if (
    action.kind === 'catalogue' &&
    action.existing?.some(
      (v) => v.toLowerCase() === values.name?.trim().toLowerCase(),
    )
  )
    return fail('A medicine with this name already exists.');
  if (action.kind === 'batch') {
    const b = action.batch;
    const manufactured = values.manufactured ?? b?.manufactured ?? '',
      received = values.received ?? b?.received ?? '',
      expires = values.expires ?? b?.expires ?? '';
    if (
      ![manufactured, received, expires].every(validDate) ||
      manufactured > received ||
      received > demoDate ||
      expires <= manufactured
    )
      return fail('Check manufacturing, receipt and expiry dates.');
    if (
      !b &&
      (!medicineCatalogue.some((m) => m.name === values.medicine) ||
        action.existing?.some(
          (v) => v.toLowerCase() === values.batch.trim().toLowerCase(),
        ))
    )
      return fail('Select a catalogue medicine and a unique batch number.');
    if (number(values.mrp) < number(values.cost))
      return fail('MRP cannot be below unit cost in this preview.');
    if (expires < demoDate)
      return {
        error: null,
        message:
          'This example batch is expired and must be quarantined; it cannot be dispensed.',
      };
  }
  if (action.kind === 'stock') {
    const delta = number(values.delta);
    if (
      !action.batch ||
      !Number.isSafeInteger(delta) ||
      delta === 0 ||
      action.batch.quantity + delta < 0
    )
      return fail(
        'Adjustment must be non-zero and cannot make physical stock negative.',
      );
  }
  if (action.kind === 'fifo') {
    let stock = batches.map((b) => ({ ...b }));
    const summary: string[] = [];
    let total = 0;
    for (const [i, medicine] of (action.medicines ?? []).entries()) {
      const plan = planFifo(medicine, number(values[`qty-${i}`]), stock);
      if (!plan)
        return fail(
          `Insufficient eligible stock or invalid quantity for ${medicine}.`,
        );
      for (const a of plan) {
        summary.push(`${medicine}: ${a.quantity} × ${a.batch}`);
        total += a.amount;
        stock = stock.map((b) =>
          b.id === a.batch ? { ...b, quantity: b.quantity - a.quantity } : b,
        );
      }
    }
    return {
      error: null,
      message: `FIFO preview: ${summary.join('; ')}. Estimated charge ₹${total.toFixed(2)}. No stock reserved or charged.`,
    };
  }
  return { error: null };
}
