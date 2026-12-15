import type { Metadata } from 'next';
import { CarePreviewRoute } from '../../../components/care/care-route';
import type { ClinicalQuery } from '../../../constants/clinical-preview';

export const metadata: Metadata = {
  title: 'Nursing, wards & beds | MedCore HMS',
};
export const dynamic = 'force-dynamic';

export default function Page({
  searchParams,
}: {
  searchParams: Promise<ClinicalQuery>;
}) {
  return <CarePreviewRoute route="/wards" searchParams={searchParams} />;
}
