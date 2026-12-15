'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import type { ApiPage, BillingInvoice, BillingPayment, CurrentUser, TestGateway } from '@medcore/types';
import { authClient, authErrorMessage, AuthClientError } from '../../lib/auth-client';
import { canCheckout, onlineCheckoutAction } from '../../lib/checkout-wire';
import { billingMoney } from '../../lib/invoice-wire';
import { Button } from '../ui/button';

const methods: TestGateway[] = ['STRIPE','RAZORPAY'];
export function PatientDemoCheckout({user,invoice,history,onRefresh}: {user:CurrentUser; invoice:BillingInvoice; history:ApiPage<BillingPayment>; onRefresh:()=>void}) {
  const [selected,setSelected] = useState<TestGateway>('STRIPE');
  const [confirmedFor,setConfirmedFor] = useState(''), [busy,setBusy] = useState(false), [review,setReview] = useState(''), [error,setError] = useState('');
  const pending = useRef(false), mounted = useRef(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; },[]);
  if (!canCheckout(user,invoice)) return null;
  const choices = methods.filter(m => onlineCheckoutAction(user,invoice,history.data,history.meta.page,m) === 'start');
  const method = choices.includes(selected) ? selected : choices[0];
  const confirmation = method ? JSON.stringify([user.id,invoice.id,invoice.outstanding,method]) : '';
  const confirmed = !!confirmation && confirmation === confirmedFor;
  async function submit() {
    if (!method || !confirmed || pending.current || review || !mounted.current || document.visibilityState !== 'visible' || document.documentElement.hasAttribute('data-medcore-session-check')) return;
    pending.current = true;
    setBusy(true); setError(''); setConfirmedFor('');
    try {
      await authClient().simulateCheckout(user,invoice,method,crypto.randomUUID(),true);
      if (mounted.current) {
        setReview('Simulated payment verified by the server. No real funds transferred. Refresh to view the confirmed ledger and receipt.');
        if (document.visibilityState === 'visible' && !document.documentElement.hasAttribute('data-medcore-session-check')) onRefresh();
      }
    } catch (failure) {
      if (mounted.current) {
        setError(failure instanceof AuthClientError && failure.status === 503 && failure.code === 'SERVICE_UNAVAILABLE' ? 'Simulated payment is disabled on this server.' : failure instanceof AuthClientError ? authErrorMessage(failure) : 'Payment response unavailable.');
        setReview('Refresh the invoice and payment history before trying again. Do not submit a duplicate payment.');
      }
    } finally { pending.current = false; if (mounted.current) setBusy(false); }
  }
  return <section className="space-y-3 rounded-lg border border-border p-4" aria-label="Simulated payment">
    <h4 className="font-semibold">Online payment (simulated demo)</h4>
    <p className="text-sm text-muted-foreground">Outstanding: {billingMoney(invoice.outstanding)}. No real money, card details, UPI ID or external account is needed.</p>
    {method ? <form className="space-y-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
      <fieldset className="flex flex-wrap gap-4" disabled={busy || !!review}><legend className="mb-2 text-sm font-medium">Simulated payment method</legend>
        {choices.map(m => <label key={m} className="flex items-center gap-2 text-sm"><input type="radio" name="demo-payment-method" checked={m === method} onChange={() => { setSelected(m); setConfirmedFor(''); }} /> {m === 'STRIPE' ? 'Card (Stripe)' : 'UPI (Razorpay)'}</label>)}
      </fieldset>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={busy || !!review} onChange={e => setConfirmedFor(e.target.checked ? confirmation : '')} /> I confirm this is a simulated payment for the reviewed balance.</label>
      <Button type="submit" disabled={!confirmed || busy || !!review}>{busy ? 'Verifying…' : `Simulate payment · ${billingMoney(invoice.outstanding)}`}</Button>
    </form> : <p className="text-sm text-muted-foreground">A new demo payment is unavailable on this balance or history page. Existing pending provider attempts must not be converted into simulated payments.</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}{review && <p role="status" className="text-sm">{review}</p>}
    <Button variant="outline" size="sm" disabled={busy} onClick={onRefresh}>Refresh invoice and payment history</Button>
  </section>;
}
