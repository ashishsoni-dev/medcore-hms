import { needsLiveWorkspace } from '../../lib/workspace-gate';
import { AuthenticatedWorkspace } from '../auth/authenticated-workspace';
import { notFound } from 'next/navigation';
import type { ClinicalQuery } from '../../constants/clinical-preview';
import {
  buildAnalyticsState,
  resolveAnalyticsRole,
} from '../../constants/analytics-preview';
import { dashboardPreviews } from '../../constants/dashboard-preview';
import { AnalyticsWorkspace } from './analytics-workspace';

export async function AnalyticsPreviewRoute({
  searchParams,
}: {
  searchParams: Promise<ClinicalQuery>;
}) {
  const query = await searchParams;
  if (await needsLiveWorkspace(query.preview))
    return <AuthenticatedWorkspace path={'/analytics'} />;
  const role = resolveAnalyticsRole(process.env.NODE_ENV, query.preview);
  if (!role) notFound();
  return (
    <AnalyticsWorkspace
      state={buildAnalyticsState(role, query)}
      userName={dashboardPreviews[role].userName}
      hospitalName={dashboardPreviews[role].hospitalName}
    />
  );
}
