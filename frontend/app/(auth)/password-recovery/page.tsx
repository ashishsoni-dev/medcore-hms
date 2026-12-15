import type { Metadata } from 'next';
import { RecoveryForm } from '../../../components/auth/auth-forms';
import { AuthLayout } from '../../../components/auth/auth-layout';

export const metadata: Metadata = { title: 'Password recovery | MedCore HMS' };

export default function Page() {
  return (
    <AuthLayout>
      <RecoveryForm />
    </AuthLayout>
  );
}
