import { needsLiveWorkspace } from '../../lib/workspace-gate';
import { AuthenticatedWorkspace } from '../auth/authenticated-workspace';
import { notFound } from 'next/navigation';
import {
  adminPreviews,
  resolveAdminRole,
  resolveAdminState,
  type AdminRoute,
  type AdminQuery,
} from '../../constants/admin-preview';
import { dashboardPreviews } from '../../constants/dashboard-preview';
import { AdminWorkspace } from './admin-workspace';

// Live identity is resolved by the authentication API; only unsigned explicit previews use fixtures.
export async function AdminPreviewRoute({
  route,
  searchParams,
}: {
  route: AdminRoute;
  searchParams: Promise<AdminQuery>;
}) {
  const query = await searchParams;
  if (await needsLiveWorkspace(query.preview))
    return <AuthenticatedWorkspace path={route} />;
  const role = resolveAdminRole(process.env.NODE_ENV, route, query.preview);
  if (!role) notFound();
  const definition = adminPreviews[route];
  const state = resolveAdminState(definition, query);
  return (
    <AdminWorkspace
      definition={definition}
      state={state}
      userName={dashboardPreviews[role].userName}
      hospitalName={dashboardPreviews[role].hospitalName}
    />
  );
}
