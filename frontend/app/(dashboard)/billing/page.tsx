import type { Metadata } from 'next';
import type { ClinicalQuery } from '../../../constants/clinical-preview';
import { BillingPreviewRoute } from '../../../components/billing/billing-route';

export const metadata: Metadata = {
  title: 'Billing, Payments & Insurance | MedCore HMS',
};
export const dynamic = 'force-dynamic';
export default function Page({
  searchParams,
}: {
  searchParams: Promise<ClinicalQuery>;
}) {
  return <BillingPreviewRoute searchParams={searchParams} />;
}
