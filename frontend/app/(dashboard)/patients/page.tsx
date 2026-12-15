import type { Metadata } from 'next';
import { ClinicalPreviewRoute } from '../../../components/clinical/clinical-route';
import type { ClinicalQuery } from '../../../constants/clinical-preview';

export const metadata: Metadata = { title: 'Patient management | MedCore HMS' };
export const dynamic = 'force-dynamic';

export default function Page({
  searchParams,
}: {
  searchParams: Promise<ClinicalQuery>;
}) {
  return <ClinicalPreviewRoute route="/patients" searchParams={searchParams} />;
}
