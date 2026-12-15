import { portalSelection } from '../../lib/portal-live';
import { needsLiveWorkspace } from '../../lib/workspace-gate';
import { AuthenticatedWorkspace } from '../auth/authenticated-workspace';
import { notFound } from 'next/navigation';
import {
  buildPortalState,
  resolvePortalRole,
} from '../../constants/portal-preview';
import type { ClinicalQuery } from '../../constants/clinical-preview';
import { PortalWorkspace } from './portal-workspace';

export async function PortalPreviewRoute({
  searchParams,
}: {
  searchParams: Promise<ClinicalQuery>;
}) {
  const query = await searchParams;
  if (await needsLiveWorkspace(query.preview))
    return <AuthenticatedWorkspace path={'/portal'} notification={query.notification} portal={portalSelection(query.tab, query.view)} />;
  const role = resolvePortalRole(process.env.NODE_ENV, query.preview);
  if (!role) notFound();
  return <PortalWorkspace state={buildPortalState(role, query)} />;
}
