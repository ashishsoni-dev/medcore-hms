import { needsLiveWorkspace } from '../../../lib/workspace-gate';
import { AuthenticatedWorkspace } from '../../../components/auth/authenticated-workspace';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { DashboardPreview } from '../../../components/dashboard/dashboard-preview';
import {
  dashboardPreviews,
  resolvePreviewRole,
} from '../../../constants/dashboard-preview';

export const metadata: Metadata = { title: 'Dashboard | MedCore HMS' };
export const dynamic = 'force-dynamic';

// Explicit unsigned development previews remain separate from live authenticated data.
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ preview?: string | string[] }>;
}) {
  const { preview } = await searchParams;
  if (await needsLiveWorkspace(preview))
    return <AuthenticatedWorkspace path="/dashboard" />;
  const role = resolvePreviewRole(process.env.NODE_ENV, preview);
  if (!role) notFound();
  return (
    <DashboardPreview
      key={role}
      role={role}
      definition={dashboardPreviews[role]}
    />
  );
}
