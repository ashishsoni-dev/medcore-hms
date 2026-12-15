'use client';

import {
  Bar,
  BarChart,
  CartesianGrid,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { Panel } from '../../constants/dashboard-preview';

export function TrendChart({
  panel,
  live = false,
}: {
  panel: Extract<Panel, { kind: 'trend' }>;
  live?: boolean;
}) {
  return (
    <figure className="dash-chart-figure">
      <div className="dash-trend-chart">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <BarChart
            data={panel.points}
            margin={{ top: 8, right: 6, bottom: 0, left: 0 }}
          >
            <CartesianGrid
              vertical={false}
              stroke="#e5edf0"
              strokeDasharray="4 4"
            />
            <XAxis
              dataKey="day"
              axisLine={false}
              tickLine={false}
              tick={{ fontSize: 11, fill: '#48616d' }}
              tickMargin={9}
            />
            <YAxis
              allowDecimals={false}
              axisLine={false}
              tickLine={false}
              tick={{ fontSize: 11, fill: '#48616d' }}
              width={32}
            />
            <Tooltip
              cursor={{ fill: '#edf8f6' }}
              contentStyle={{
                borderRadius: 10,
                border: '1px solid #d6e6e9',
                fontSize: 12,
              }}
            />
            <Bar
              dataKey="value"
              name={panel.unit}
              fill="#00877e"
              radius={[6, 6, 0, 0]}
              maxBarSize={34}
              isAnimationActive={false}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="dash-chart-caption">
        {panel.unit} per day · {live ? 'Live hospital data' : 'demonstration data'}
      </figcaption>
      <details className="dash-chart-data">
        <summary>View chart values</summary>
        <dl>
          {panel.points.map((point) => (
            <div key={point.day}>
              <dt>{point.day}</dt>
              <dd>{point.value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </figure>
  );
}

export function OccupancyChart({
  panel,
}: {
  panel: Extract<Panel, { kind: 'occupancy' }>;
}) {
  const total = panel.occupied + panel.available + panel.unavailable;
  const segments = [
    {
      name: panel.occupiedLabel ?? 'Occupied',
      value: panel.occupied,
      fill: '#00877e',
    },
    {
      name: panel.availableLabel ?? 'Available',
      value: panel.available,
      fill: '#9adbd3',
    },
    {
      name: panel.unavailableLabel ?? 'Unavailable',
      value: panel.unavailable,
      fill: '#d2a654',
    },
  ];
  const percent = total ? Math.round((panel.occupied / total) * 1000) / 10 : 0;
  return (
    <figure className="dash-occupancy">
      <div
        className="dash-donut"
        aria-label={`${panel.occupied} of ${total} ${panel.label.toLowerCase()}`}
      >
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <PieChart>
            <Pie
              data={segments.filter((segment) => segment.value > 0)}
              nameKey="name"
              dataKey="value"
              innerRadius="70%"
              outerRadius="94%"
              paddingAngle={2}
              stroke="none"
              startAngle={90}
              endAngle={-270}
              isAnimationActive={false}
            />
            <Tooltip
              contentStyle={{
                borderRadius: 10,
                border: '1px solid #d6e6e9',
                fontSize: 12,
              }}
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="dash-donut-center" aria-hidden="true">
          <strong>
            {panel.occupied}/{total}
          </strong>
          <span>{panel.label}</span>
        </div>
      </div>
      <figcaption className="dash-legend">
        {segments.map((segment) => (
          <div key={segment.name}>
            <span
              className="dash-legend-dot"
              style={{ backgroundColor: segment.fill }}
              aria-hidden="true"
            />
            <span>{segment.name}</span>
            <strong>{segment.value}</strong>
          </div>
        ))}
        <p className="dash-legend-summary">
          {percent}% {panel.occupiedLabel?.toLowerCase() ?? 'occupied'}
        </p>
      </figcaption>
    </figure>
  );
}
