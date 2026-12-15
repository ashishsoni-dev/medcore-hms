'use client';

import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { AnalyticsReport } from '../../constants/analytics-preview';
import { reportValue } from '../../lib/analytics-format';

export function AnalyticsChart({ report, live = false }: { report: AnalyticsReport; live?: boolean }) {
  const format = (value: number) => reportValue(value, report.unit);
  return (
    <figure className="ar-chart-figure">
      <div className="ar-chart-frame" aria-hidden="true">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <BarChart
            accessibilityLayer={false}
            data={report.points}
            margin={{ top: 12, right: 10, bottom: 12, left: 0 }}
          >
            <CartesianGrid
              vertical={false}
              stroke="#e1ecee"
              strokeDasharray="4 4"
            />
            <XAxis
              dataKey="label"
              axisLine={false}
              tickLine={false}
              tick={{ fontSize: 11, fill: '#48616d' }}
              tickMargin={10}
              minTickGap={12}
            />
            <YAxis
              allowDecimals={false}
              width={report.unit === 'currency' ? 78 : 32}
              axisLine={false}
              tickLine={false}
              tick={{ fontSize: 11, fill: '#48616d' }}
              tickFormatter={format}
              domain={[0, 'auto']}
            />
            <Tooltip
              cursor={{ fill: '#edf8f6' }}
              contentStyle={{
                borderRadius: 10,
                border: '1px solid #d6e6e9',
                fontSize: 12,
              }}
              formatter={(value) =>
                typeof value === 'number' ? format(value) : String(value ?? '')
              }
            />
            <Bar
              dataKey="value"
              name={report.chartTitle}
              fill="#00877e"
              radius={[6, 6, 0, 0]}
              maxBarSize={62}
              isAnimationActive={false}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="ar-chart-caption">
        {report.unit === 'currency' ? 'Amounts in INR' : 'Record counts'} ·
        {live ? 'Live aggregate snapshot' : 'Fictional snapshot'}
      </figcaption>
      <details className="ar-chart-values">
        <summary>View exact chart values</summary>
        <dl>
          {report.points.map((p) => (
            <div key={p.label}>
              <dt>{p.label}</dt>
              <dd>{format(p.value)}</dd>
            </div>
          ))}
        </dl>
      </details>
    </figure>
  );
}
