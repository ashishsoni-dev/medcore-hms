'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import type { ApiPage, BillingInvoice, BillingPayment, CurrentUser, TestGateway } from '@medcore/types';
import { authClient, authErrorMessage, AuthClientError } from '../../lib/auth-client';
import { canCheckout, checkoutDescriptor, onlineCheckoutAction } from '../../lib/checkout-wire';
import { prepareRazorpayCheckout, type RazorpayCheckoutSession } from '../../lib/razorpay-checkout';
import { billingMoney } from '../../lib/invoice-wire';
import { Button } from '../ui/button';

const gateways: TestGateway[] = ['STRIPE', 'RAZORPAY'];
const label = (method: TestGateway) => method === 'STRIPE' ? 'Stripe' : 'Razorpay';
const reviewHistory = 'Refresh the invoice and payment history before another action. Only the server can confirm payment.';

/** Checkout requires explicit review of the exact gateway and amount. The
 * browser never settles a payment, stores a checkout URL, or replays a write. */
export function PatientTestCheckout({ user, invoice, history, onRefresh }: { user: CurrentUser; invoice: BillingInvoice; history: ApiPage<BillingPayment>; onRefresh: () => void }) {
  const [selected,setSelected] = useState<TestGateway>('STRIPE');
  const [confirmedFor,setConfirmedFor] = useState(''), [busy,setBusy] = useState(false), [review,setReview] = useState(''), [error,setError] = useState('');
  const pending = useRef(false);
  const lifecycle = useRef<{ active: boolean; version: number; session: RazorpayCheckoutSession | null } | null>(null);
  useLayoutEffect(() => {
    const current = { active: true, version: 0, session: null as RazorpayCheckoutSession | null };
    lifecycle.current = current;
    const invalidate = () => {
      current.version++;
      const session = current.session;
      current.session = null;
      if (session) {
        session.close();
        pending.current = false;
        if (current.active) {
          setBusy(false);
          setReview(reviewHistory);
        }
      }
    };
    const observer = new MutationObserver(invalidate);
    observer.observe(document.documentElement,{ attributes: true, attributeFilter: ['data-medcore-session-check'] });
    document.addEventListener('visibilitychange',invalidate);
    window.addEventListener('pagehide',invalidate);
    return () => {
      current.active = false;
      observer.disconnect();
      document.removeEventListener('visibilitychange',invalidate);
      window.removeEventListener('pagehide',invalidate);
      current.session?.close();
      current.session = null;
    };
  },[]);
  if (!canCheckout(user,invoice)) return null;
  const choices = gateways.filter(method => onlineCheckoutAction(user,invoice,history.data,history.meta.page,method) !== null);
  const method = choices.includes(selected) ? selected : choices[0];
  const action = method ? onlineCheckoutAction(user,invoice,history.data,history.meta.page,method) : null;
  const confirmation = action ? JSON.stringify([user.id,invoice.id,invoice.outstanding,method,action === 'start' ? 'start' : action.id]) : '';
  const confirmed = !!confirmation && confirmedFor === confirmation;
  async function submit() {
    const current = lifecycle.current;
    if (!method || !action || !confirmed || pending.current || review || !current?.active || document.visibilityState !== 'visible' || document.documentElement.hasAttribute('data-medcore-session-check')) return;
    const version = current.version;
    const isCurrent = () => current.active && current.version === version && document.visibilityState === 'visible' && !document.documentElement.hasAttribute('data-medcore-session-check');
    pending.current = true;
    setBusy(true); setError(''); setConfirmedFor('');
    try {
      const result = action === 'start'
        ? await authClient().beginTestCheckout(user,invoice,method,crypto.randomUUID(),true)
        : await authClient().resumeTestCheckout(user,invoice,action,true);
      if (!current.active) return;
      if (result.status === 'created' || result.status === 'resumed') {
        const checkout = checkoutDescriptor(result.checkout,method);
        if (!checkout || result.amount !== invoice.outstanding) throw new AuthClientError(503,'INVALID_RESPONSE');
        setReview('Checkout is reserved. Reload the invoice before resuming the same payment.');
        if (!isCurrent()) return;
        if (checkout.method === 'STRIPE') {
          const link = document.createElement('a');
          link.href = checkout.url;
          link.rel = 'noreferrer noopener';
          link.referrerPolicy = 'no-referrer';
          link.click();
        } else {
          const session = await prepareRazorpayCheckout(checkout,result.amount,isCurrent,() => {
            current.session = null;
            pending.current = false;
            if (current.active) { setBusy(false); setReview(reviewHistory); }
          });
          if (!session) return;
          if (!isCurrent()) { session.close(); return; }
          current.session = session;
          if (!session.open()) { session.close(); current.session = null; }
        }
      } else {
        setReview(result.status === 'existing' && result.paymentStatus !== 'PENDING'
          ? 'The server reports a terminal attempt. Refresh to check the confirmed ledger and any receipt.'
          : 'The payment is pending. Refresh the history and resume the original attempt when available. Do not pay again.');
      }
    } catch (failure) {
      current.session?.close(); current.session = null;
      if (current.active) {
        setError(failure instanceof AuthClientError && failure.status === 503 && failure.code === 'SERVICE_UNAVAILABLE'
          ? 'Online test checkout is unavailable. A configured online provider is required.'
          : failure instanceof AuthClientError ? authErrorMessage(failure) : 'Checkout could not open. The payment may still be pending.');
        setReview('Reload the invoice and payment history before another action. A failed response does not prove that no payment was reserved.');
      }
    } finally {
      if (!current.session) {
        pending.current = false;
        if (current.active) setBusy(false);
      }
    }
  }
  return <section className="space-y-3 rounded-lg border border-border p-4" aria-label="Online test payment">
    <h4 className="font-semibold">Online payment (test mode)</h4>
    <p className="text-sm text-muted-foreground">Outstanding: {billingMoney(invoice.outstanding)}. Stripe and Razorpay require configured online test providers. Never enter real payment or contact details in this demo.</p>
    {method && action ? <form className="space-y-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
      {choices.length > 1 && <fieldset className="flex flex-wrap gap-4" disabled={busy || !!review}>
        <legend className="mb-2 text-sm font-medium">Payment provider</legend>
        {choices.map(option => <label key={option} className="flex items-center gap-2 text-sm"><input type="radio" name="test-payment-provider" checked={method === option} onChange={() => { setSelected(option); setConfirmedFor(''); }} /> {label(option)}{option === 'STRIPE' ? ' · Card' : ''}</label>)}
      </fieldset>}
      <p className="text-sm font-medium">{action === 'start' ? `${label(method)} test checkout` : `Resume your existing ${label(method)} test payment`}</p>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={busy || !!review} onChange={e => setConfirmedFor(e.target.checked ? confirmation : '')} /> I have reviewed this invoice and its outstanding balance.</label>
      <Button type="submit" disabled={!confirmed || busy || !!review}>{busy ? 'Checking payment…' : action === 'start' ? `Continue to ${label(method)} · ${billingMoney(invoice.outstanding)}` : `Resume ${label(method)} checkout`}</Button>
    </form> : <p className="text-sm text-muted-foreground">Online checkout is not available for this balance or payment-history page. Review existing attempts before continuing.</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {review && <p role="status" className="text-sm">{review}</p>}
    <Button variant="outline" size="sm" disabled={busy} onClick={onRefresh}>Refresh invoice and payment history</Button>
    <p className="text-xs text-muted-foreground">Only a server-verified payment updates the invoice and enables its receipt. Returning from checkout does not confirm payment.</p>
  </section>;
}
