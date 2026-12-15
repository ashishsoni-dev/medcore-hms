import type {
  PatientInput,
  PatientProfile,
  PatientUpdate,
} from '@medcore/types';

export function patientChanges(
  initial: PatientProfile,
  next: PatientInput,
  selfOnly: boolean,
): PatientUpdate {
  const patch: PatientUpdate = {};
  if (!selfOnly) {
    if (initial.name !== next.name) patch.name = next.name;
    if (initial.dateOfBirth !== next.dateOfBirth)
      patch.dateOfBirth = next.dateOfBirth;
    if (initial.sex !== next.sex) patch.sex = next.sex;
  }
  if (initial.email !== next.email) patch.email = next.email ?? null;
  if (initial.phone !== next.phone) patch.phone = next.phone ?? null;
  const addressKey = (a: PatientInput['address']) =>
    a
      ? JSON.stringify([
          a.line1,
          a.line2 || '',
          a.city,
          a.state,
          a.postalCode,
          a.country,
        ])
      : null;
  const contactKey = (c: PatientInput['emergencyContact']) =>
    c ? JSON.stringify([c.name, c.phone, c.relationship]) : null;
  if (addressKey(initial.address) !== addressKey(next.address))
    patch.address = next.address ?? null;
  if (
    contactKey(initial.emergencyContact) !== contactKey(next.emergencyContact)
  )
    patch.emergencyContact = next.emergencyContact ?? null;
  return patch;
}
