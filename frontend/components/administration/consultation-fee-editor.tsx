'use client';

import { consultationFeeFormSchema } from '../../lib/administration-validation';

import { useState, type FormEvent } from 'react';
import { departmentFee } from '../../lib/auth-client';
import { Button } from '../ui/button';
import { Input, Label } from '../ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '../ui/dialog';

/** A fee change sends only the normalized amount; unrelated profile fields
 * are not overwritten by the billing configuration view. */
export function ConsultationFeeEditor({ name, currentFee, busy, error, onClose, onSave }: {
  name: string;
  currentFee: string;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (input: { consultationFee: string }) => Promise<void>;
}) {
  const [fee, setFee] = useState(currentFee);
  const [invalid, setInvalid] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const consultationFee = departmentFee(fee.trim());
    if (consultationFee === null || !consultationFeeFormSchema.safeParse({ consultationFee }).success) {
      setInvalid('Enter a non-negative INR fee with up to two decimal places.');
      return;
    }
    setInvalid('');
    await onSave({ consultationFee });
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-w-md">
      <DialogTitle>Edit consultation fee</DialogTitle>
      <DialogDescription>{name}. Existing frozen invoice charges are not changed.</DialogDescription>
      <form className="mt-5 space-y-4" onSubmit={event => void submit(event)}>
        <div><Label htmlFor="billing-consultation-fee">Consultation fee (INR)</Label><Input id="billing-consultation-fee" required inputMode="decimal" maxLength={15} value={fee} disabled={busy} onChange={event => setFee(event.target.value)} /></div>
        {(invalid || error) && <p role="alert" className="text-sm text-destructive">{invalid || error}</p>}
        <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save fee'}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
