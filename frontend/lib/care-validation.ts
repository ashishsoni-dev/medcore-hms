import type { CareAction } from '../constants/care-preview';

export function reviewCareAction(
  action: CareAction,
  values: Record<string, string>,
  file?: { name: string; size: number; type: string },
): string | null {
  if (action.deferred) return null;
  for (const f of action.fields) {
    const value = (values[f.key] ?? '').trim();
    if (f.type === 'file') continue;
    if (!value) {
      if (!f.optional) return `Enter ${f.label.toLowerCase()}.`;
      continue;
    }
    if (f.options && !f.options.some((o) => o.value === value))
      return 'Select an option from the permitted sample list.';
    if (f.maxLength && value.length > f.maxLength)
      return `${f.label} exceeds its length limit.`;
    if (f.type === 'number') {
      const n = Number(value);
      if (
        !Number.isFinite(n) ||
        (f.min !== undefined && n < f.min) ||
        (f.max !== undefined && n > f.max) ||
        (f.step === 1 && !Number.isInteger(n))
      )
        return `Enter a valid ${f.label.toLowerCase()}.`;
    }
  }
  if (
    action.kind === 'vitals' &&
    Number(values.systolic) <= Number(values.diastolic)
  )
    return 'Systolic pressure must be greater than diastolic pressure.';
  if (
    action.kind === 'prescription' &&
    ['medicine2', 'form2', 'dose2', 'frequency2', 'duration2'].some((k) =>
      values[k]?.trim(),
    ) &&
    !['medicine2', 'form2', 'dose2', 'frequency2', 'duration2'].every((k) =>
      values[k]?.trim(),
    )
  )
    return 'Complete every field for the second medicine or leave all second-item fields empty.';
  if (
    action.kind === 'attachment' &&
    (!file ||
      file.size <= 0 ||
      file.size > 20 * 1024 * 1024 ||
      !(
        (/\.pdf$/i.test(file.name) && file.type === 'application/pdf') ||
        (/\.png$/i.test(file.name) && file.type === 'image/png') ||
        (/\.jpe?g$/i.test(file.name) && file.type === 'image/jpeg')
      ))
  )
    return 'Select a non-empty PDF, PNG or JPEG sample up to 20 MB. File signatures will be verified by the live API.';
  if (action.kind === 'medication') {
    const date = values.date ?? '',
      time = values.time ?? '';
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
      !action.snapshot ||
      date > action.snapshot.date ||
      (date === action.snapshot.date && time > action.snapshot.time) ||
      Number.isNaN(Date.parse(`${date}T00:00:00Z`)) ||
      new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date
    )
      return 'Enter a valid administration date and time no later than the demo snapshot.';
    if (
      action.earliest &&
      (date < action.earliest.date ||
        (date === action.earliest.date && time < action.earliest.time))
    )
      return 'Administration cannot precede the selected bed admission.';
  }
  if (action.kind === 'facility' && action.facility) {
    const { kind, parent, existing } = action.facility;
    const name = values.name.trim().toLowerCase();
    if (
      existing.some(
        (item) =>
          item.name.toLowerCase() === name &&
          (kind !== 'room' || item.parent === values.ward),
      )
    )
      return 'Facility name or reference already exists in this scope.';
    if (parent && parent !== (kind === 'room' ? values.ward : values.room))
      return 'Existing facility parents cannot be changed in this preview.';
  }
  return null;
}
