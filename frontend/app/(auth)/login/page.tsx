import { redirectSignedInBrowser } from '../../../lib/workspace-gate';
import type { Metadata } from 'next';
import { LoginForm } from '../../../components/auth/auth-forms';
import { AuthLayout } from '../../../components/auth/auth-layout';

export const metadata: Metadata = { title: 'Sign in | MedCore HMS' };

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string | string[] }>;
}) {
  await redirectSignedInBrowser();
  const { reason } = await searchParams;
  return (
    <AuthLayout>
      <LoginForm
        expired={reason === 'session-expired'}
        googleResult={
          reason === 'google-ready'
            ? 'ready'
            : reason === 'google-failed'
              ? 'failed'
              : undefined
        }
      />
    </AuthLayout>
  );
}
