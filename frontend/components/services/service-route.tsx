import { needsLiveWorkspace } from '../../lib/workspace-gate';
import { AuthenticatedWorkspace } from '../auth/authenticated-workspace';
import { notFound } from 'next/navigation';
import {
  buildServiceState,
  resolveServiceRole,
  type ServiceRoute,
} from '../../constants/service-preview';
import type { ClinicalQuery } from '../../constants/clinical-preview';
import { dashboardPreviews } from '../../constants/dashboard-preview';
import { ServiceWorkspace } from './service-workspace';

export async function ServicePreviewRoute({
  route,
  searchParams,
}: {
  route: ServiceRoute;
  searchParams: Promise<ClinicalQuery>;
}) {
  const query = await searchParams;
  if (await needsLiveWorkspace(query.preview))
    return <AuthenticatedWorkspace path={route} notification={route === '/pharmacy' ? query.notification : undefined} />;
  const role = resolveServiceRole(process.env.NODE_ENV, route, query.preview);
  if (!role) notFound();
  return (
    <ServiceWorkspace
      state={buildServiceState(route, role, query)}
      userName={dashboardPreviews[role].userName}
      hospitalName={dashboardPreviews[role].hospitalName}
    />
  );
}
