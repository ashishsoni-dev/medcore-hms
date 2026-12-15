import { needsLiveWorkspace } from '../../lib/workspace-gate';
import { AuthenticatedWorkspace } from '../auth/authenticated-workspace';
import { notFound } from 'next/navigation';
import {
  buildCareState,
  resolveCareRole,
  type CareRoute,
} from '../../constants/care-preview';
import type { ClinicalQuery } from '../../constants/clinical-preview';
import { dashboardPreviews } from '../../constants/dashboard-preview';
import { CareWorkspace } from './care-workspace';

export async function CarePreviewRoute({
  route,
  searchParams,
}: {
  route: CareRoute;
  searchParams: Promise<ClinicalQuery>;
}) {
  const query = await searchParams;
  if (await needsLiveWorkspace(query.preview))
    return <AuthenticatedWorkspace path={route} notification={route === '/medical-records' ? query.notification : undefined} />;
  const role = resolveCareRole(process.env.NODE_ENV, route, query.preview);
  if (!role) notFound();
  const state = buildCareState(route, role, query);
  return (
    <CareWorkspace
      state={state}
      userName={dashboardPreviews[role].userName}
      hospitalName={dashboardPreviews[role].hospitalName}
    />
  );
}
