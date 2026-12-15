import { needsLiveWorkspace } from '../../lib/workspace-gate';
import { AuthenticatedWorkspace } from '../auth/authenticated-workspace';
import { notFound } from 'next/navigation';
import {
  buildClinicalState,
  resolveClinicalRole,
  type ClinicalQuery,
  type ClinicalRoute,
} from '../../constants/clinical-preview';
import { dashboardPreviews } from '../../constants/dashboard-preview';
import { ClinicalWorkspace } from './clinical-workspace';

export async function ClinicalPreviewRoute({
  route,
  searchParams,
}: {
  route: ClinicalRoute;
  searchParams: Promise<ClinicalQuery>;
}) {
  const query = await searchParams;
  if (await needsLiveWorkspace(query.preview))
    return <AuthenticatedWorkspace path={route} notification={route === '/appointments' ? query.notification : undefined} />;
  const role = resolveClinicalRole(process.env.NODE_ENV, route, query.preview);
  if (!role) notFound();
  const state = buildClinicalState(route, role, query);
  return (
    <ClinicalWorkspace
      state={state}
      userName={dashboardPreviews[role].userName}
      hospitalName={dashboardPreviews[role].hospitalName}
    />
  );
}
