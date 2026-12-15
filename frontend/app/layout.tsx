import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import '@fontsource-variable/inter';
import './globals.css';
import { AppToaster } from '../components/shared/app-toaster';

export const metadata: Metadata = {
  title: 'MedCore HMS',
  description: 'Hospital management system',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh bg-background font-sans text-sm text-foreground antialiased">
        {children}
        <AppToaster />
        <div
          id="medcore-session-veil"
          style={{ display: 'none' }}
          role="status"
          aria-live="polite"
        >
          <div className="flex max-w-sm items-center gap-3 rounded-xl border border-border bg-card p-5 shadow-panel">
            <span
              aria-hidden="true"
              className="size-5 shrink-0 rounded-full border-2 border-primary/25 border-t-primary animate-spin motion-reduce:animate-none"
            />
            <div>
              <p className="font-semibold">Checking your session…</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Returning to your workspace securely.
              </p>
            </div>
          </div>
        </div>
      </body>
    </html>
  );
}
