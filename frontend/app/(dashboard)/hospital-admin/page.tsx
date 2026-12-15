import type { Metadata } from 'next';
import { AdminPreviewRoute } from '../../../components/administration/admin-route';
import type { AdminQuery } from '../../../constants/admin-preview';

export const metadata: Metadata = {
  title: 'Hospital administration | MedCore HMS',
};
export const dynamic = 'force-dynamic';

export default function Page({
  searchParams,
}: {
  searchParams: Promise<AdminQuery>;
}) {
  return (
    <AdminPreviewRoute route="/hospital-admin" searchParams={searchParams} />
  );
}
