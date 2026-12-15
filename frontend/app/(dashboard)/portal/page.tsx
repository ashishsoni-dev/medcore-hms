import type { Metadata } from 'next';
import type { ClinicalQuery } from '../../../constants/clinical-preview';
import { PortalPreviewRoute } from '../../../components/portal/portal-route';

export const metadata: Metadata = { title: 'Patient Portal | MedCore HMS' };
export const dynamic = 'force-dynamic';
export default function Page({
  searchParams,
}: {
  searchParams: Promise<ClinicalQuery>;
}) {
  return <PortalPreviewRoute searchParams={searchParams} />;
}
