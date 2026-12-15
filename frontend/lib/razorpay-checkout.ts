import { checkoutDescriptor, checkoutPaise } from './checkout-wire.ts';

export const razorpaySdkUrl = 'https://checkout.razorpay.com/v1/checkout.js';

type Options = {
  key: string;
  amount: number;
  currency: 'INR';
  order_id: string;
  name: string;
  description: string;
  theme: { color: string };
  retry: { enabled: false };
  remember_customer: false;
  modal: { animation: false; ondismiss: () => void };
  handler: () => void;
};
type Instance = { open: () => void; close: () => void };
type Constructor = new (options: Options) => Instance;
type Loader = () => Promise<Constructor>;
export type RazorpayCheckoutSession = { open: () => boolean; close: () => void };
const unavailable = () => new Error('Razorpay test checkout is unavailable.');

/** Fixed provider source; no preload, arbitrary URL, or automatic retry.
 * A failed/uncertain load is sticky until a full browser reload. */
export function createRazorpayLoader(doc: Document, readConstructor: () => unknown, timeoutMs = 12000): Loader {
  let pending: Promise<Constructor> | undefined;
  return () => pending ??= new Promise<Constructor>((resolve, reject) => {
    if (readConstructor() !== undefined) { reject(unavailable()); return; }
    const script = doc.createElement('script');
    script.src = razorpaySdkUrl;
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    let finished = false;
    const timeout = setTimeout(() => finish(false), timeoutMs);
    function finish(loaded: boolean) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      script.onload = null;
      script.onerror = null;
      const sdk = loaded ? readConstructor() : undefined;
      if (typeof sdk === 'function') resolve(sdk as Constructor);
      else { script.remove(); reject(unavailable()); }
    }
    script.onload = () => finish(true);
    script.onerror = () => finish(false);
    try { doc.head.appendChild(script); } catch { finish(false); }
  });
}
let browserLoader: Loader | undefined;
function loadBrowserSdk() {
  browserLoader ??= createRazorpayLoader(document, () => (window as Window & { Razorpay?: unknown }).Razorpay);
  return browserLoader();
}

/** Only an exact server-validated test order can request the SDK. Neither
 * provider callback is evidence of settlement; discard its entire payload. */
export async function prepareRazorpayCheckout(raw: unknown, amount: unknown, isCurrent: () => boolean, onClosed: () => void, load: Loader = loadBrowserSdk): Promise<RazorpayCheckoutSession | null> {
  const checkout = checkoutDescriptor(raw, 'RAZORPAY');
  const paise = checkoutPaise('RAZORPAY', amount);
  if (!checkout || checkout.method !== 'RAZORPAY' || paise === null) throw unavailable();
  if (!isCurrent()) return null;
  const Sdk = await load();
  if (!isCurrent()) return null;
  let instance: Instance | undefined;
  let done = false;
  let opened = false;
  function close() {
    if (done) return;
    done = true;
    try { instance?.close(); } catch { /* Provider close is best effort. */ }
    instance = undefined;
  }
  function finish() {
    if (done || !opened) return;
    const notify = isCurrent();
    close();
    if (notify) onClosed();
  }
  return {
    open() {
      if (done || opened || !isCurrent()) return false;
      opened = true;
      try {
        instance = new Sdk({
          key: checkout.publicKey,
          amount: paise,
          currency: 'INR',
          order_id: checkout.reference,
          name: 'MedCore HMS',
          description: 'Fictional test payment',
          theme: { color: '#007e78' },
          retry: { enabled: false },
          remember_customer: false,
          modal: { animation: false, ondismiss: finish },
          handler: finish,
        });
        if (typeof instance.open !== 'function' || typeof instance.close !== 'function') throw unavailable();
        if (done || !isCurrent()) {
          // Even a synchronous callback during construction must not open it.
          if (done) { try { instance.close(); } catch { /* Best effort. */ } instance = undefined; }
          else close();
          return false;
        }
        instance.open();
        return true;
      } catch { close(); throw unavailable(); }
    },
    close,
  };
}
