import type { Metadata } from 'next';
import { VerificationForm } from '../../../components/auth/auth-forms';
import { AuthLayout } from '../../../components/auth/auth-layout';

export const metadata: Metadata = {
  title: 'Identity verification | MedCore HMS',
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ channel?: string | string[] }>;
}) {
  const { channel } = await searchParams;
  return (
    <AuthLayout>
      <VerificationForm
        key={channel === 'phone' ? 'phone' : 'email'}
        phone={channel === 'phone'}
      />
    </AuthLayout>
  );
}
