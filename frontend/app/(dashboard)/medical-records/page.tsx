import type { Metadata } from 'next';
import { CarePreviewRoute } from '../../../components/care/care-route';
import type { ClinicalQuery } from '../../../constants/clinical-preview';

export const metadata: Metadata = {
  title: 'EMR & prescriptions | MedCore HMS',
};
export const dynamic = 'force-dynamic';

export default function Page({
  searchParams,
}: {
  searchParams: Promise<ClinicalQuery>;
}) {
  return (
    <CarePreviewRoute route="/medical-records" searchParams={searchParams} />
  );
}
