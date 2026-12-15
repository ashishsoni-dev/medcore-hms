import type { LabReportDetail } from '@medcore/types';
import { renderLocalPdf } from '../documents/local-pdf';
import { labReportHtml } from './report-policy';

export function renderLabReportPdf(report: LabReportDetail): Promise<Buffer> {
  return renderLocalPdf(() => labReportHtml(report));
}
