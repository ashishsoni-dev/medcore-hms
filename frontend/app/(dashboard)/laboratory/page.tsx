import type { Metadata } from 'next';
import type { ClinicalQuery } from '../../../constants/clinical-preview';
import { ServicePreviewRoute } from '../../../components/services/service-route';

export const metadata: Metadata = {
  title: 'Laboratory Management | MedCore HMS',
};
export const dynamic = 'force-dynamic';

export default function Page({
  searchParams,
}: {
  searchParams: Promise<ClinicalQuery>;
}) {
  return (
    <ServicePreviewRoute route="/laboratory" searchParams={searchParams} />
  );
}
