import { needsLiveWorkspace } from '../../../lib/workspace-gate';
import { AuthenticatedWorkspace } from '../../../components/auth/authenticated-workspace';
import type { Metadata } from 'next';
import type { ClinicalQuery } from '../../../constants/clinical-preview';
import { notFound } from 'next/navigation';
import { resolveNotificationRole } from '../../../constants/notification-preview';
import { dashboardPreviews } from '../../../constants/dashboard-preview';
import { NotificationWorkspace } from '../../../components/notifications/notification-workspace';

export const metadata: Metadata = { title: 'Notifications | MedCore HMS' };
export const dynamic = 'force-dynamic';
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<ClinicalQuery>;
}) {
  const query = await searchParams;
  if (await needsLiveWorkspace(query.preview))
    return <AuthenticatedWorkspace path={'/notifications'} />;
  const role = resolveNotificationRole(process.env.NODE_ENV, query.preview);
  if (!role) notFound();
  const identity = dashboardPreviews[role];
  return (
    <NotificationWorkspace
      role={role}
      name={identity.userName}
      hospitalName={identity.hospitalName}
      query={query}
    />
  );
}
