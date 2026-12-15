import { needsLiveWorkspace } from '../../lib/workspace-gate';
import { AuthenticatedWorkspace } from '../auth/authenticated-workspace';
import { notFound } from 'next/navigation';
import type { ClinicalQuery } from '../../constants/clinical-preview';
import {
  buildBillingState,
  resolveBillingRole,
} from '../../constants/billing-preview';
import { dashboardPreviews } from '../../constants/dashboard-preview';
import { BillingWorkspace } from './billing-workspace';

export async function BillingPreviewRoute({
  searchParams,
}: {
  searchParams: Promise<ClinicalQuery>;
}) {
  const query = await searchParams;
  if (await needsLiveWorkspace(query.preview))
    return <AuthenticatedWorkspace path={'/billing'} />;
  const role = resolveBillingRole(process.env.NODE_ENV, query.preview);
  if (!role) notFound();
  return (
    <BillingWorkspace
      state={buildBillingState(role, query)}
      userName={dashboardPreviews[role].userName}
      hospitalName={dashboardPreviews[role].hospitalName}
    />
  );
}
