import { redirectSignedInBrowser } from '../../../lib/workspace-gate';
import type { Metadata } from 'next';
import { RegisterForm } from '../../../components/auth/auth-forms';
import { AuthLayout } from '../../../components/auth/auth-layout';

export const metadata: Metadata = {
  title: 'Patient registration | MedCore HMS',
};

export default async function Page() {
  await redirectSignedInBrowser();
  return (
    <AuthLayout>
      <RegisterForm />
    </AuthLayout>
  );
}
