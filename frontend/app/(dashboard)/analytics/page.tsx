import type { Metadata } from 'next';
import type { ClinicalQuery } from '../../../constants/clinical-preview';
import { AnalyticsPreviewRoute } from '../../../components/analytics/analytics-route';

export const metadata: Metadata = {
  title: 'Analytics & Reports | MedCore HMS',
};
export const dynamic = 'force-dynamic';
export default function Page({
  searchParams,
}: {
  searchParams: Promise<ClinicalQuery>;
}) {
  return <AnalyticsPreviewRoute searchParams={searchParams} />;
}
