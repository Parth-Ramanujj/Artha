import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { DaySums } from './types';

/** "29 Dec" */
const shortDay = (day: string) =>
  new Date(day).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const short = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
const TICK = { fontSize: 12, fill: 'var(--text-secondary)' };

/** One bar a day. Hidden from screen readers: the table of the days has the same numbers. */
export function DayChart({
  title,
  daily,
  value,
  text,
}: {
  title: string;
  daily: DaySums[];
  value: (day: DaySums) => number;
  /** The exact value, for the box at the bar. */
  text: (value: number) => string;
}) {
  return (
    <figure className="sh-card sh-analytics-chart">
      <figcaption>{title}</figcaption>
      <div aria-hidden="true">
        <ResponsiveContainer width="100%" height={220}>
          <BarChart
            data={daily}
            margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
            accessibilityLayer={false} // it would put a stop for the keyboard in a hidden place
          >
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey="day" tickFormatter={shortDay} tick={TICK} minTickGap={16} />
            <YAxis allowDecimals={false} width={48} tick={TICK} tickFormatter={(n: number) => short.format(n)} />
            <Tooltip
              cursor={{ fill: 'var(--border)', opacity: 0.4 }}
              contentStyle={{
                background: 'var(--bg-card)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                color: 'var(--text-primary)',
              }}
              itemStyle={{ color: 'var(--text-primary)', fontWeight: 600 }}
              labelFormatter={day => shortDay(String(day))}
              formatter={n => text(Number(n))}
            />
            <Bar
              dataKey={value}
              name={title}
              fill="var(--info)"
              radius={[4, 4, 0, 0]}
              maxBarSize={24}
              isAnimationActive={false}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}
