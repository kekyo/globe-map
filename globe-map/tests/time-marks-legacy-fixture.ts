// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

// Frozen JavaScript reference from b135808; independent of native mark calculations.
import type { RecordTimeRange as TemporalRange } from 'globe-map';

/** Time zone used by the shared timeline controls. */
export type TimelineZone = 'UTC' | 'local';

/** A short label placed on the continuous millisecond axis. */
export interface TimelineMark {
  /** Absolute UTC timestamp in milliseconds. */
  readonly value: number;
  /** Visible short date, time, or current-time label. */
  readonly label: string;
  /** Label anchor keeping the text inside the slider. */
  readonly align: 'start' | 'center' | 'end';
  /** Conservative text width in CSS pixels at the toolbar's 10px font size. */
  readonly labelWidth: number;
}

/** Inputs for calendar-aware timeline labels. */
export interface TimelineMarkOptions {
  /** Inclusive displayed axis. */
  readonly range: TemporalRange;
  /** Available slider width in CSS pixels. */
  readonly width: number;
  /** Actual current UTC timestamp; never the selected or last received time. */
  readonly now: number;
  /** Display time zone. */
  readonly zone: TimelineZone;
  /** Localized label for the actual current instant. */
  readonly nowLabel: string;
}

type Unit = 'second' | 'minute' | 'hour' | 'day' | 'month' | 'year';
interface Interval {
  unit: Unit;
  count: number;
  approximateMs: number;
}
const second = 1000,
  minute = 60000,
  hour = 3600000,
  day = 86400000;
const intervals: readonly Interval[] = [
  ...[1, 5, 10, 15, 30].map((count) => ({
    unit: 'second' as const,
    count,
    approximateMs: count * second,
  })),
  ...[1, 5, 10, 15, 30].map((count) => ({
    unit: 'minute' as const,
    count,
    approximateMs: count * minute,
  })),
  ...[1, 3, 6, 12].map((count) => ({
    unit: 'hour' as const,
    count,
    approximateMs: count * hour,
  })),
  ...[1, 2, 7, 14].map((count) => ({
    unit: 'day' as const,
    count,
    approximateMs: count * day,
  })),
  ...[1, 3, 6].map((count) => ({
    unit: 'month' as const,
    count,
    approximateMs: count * 30 * day,
  })),
  ...[1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 10000, 100000].map((count) => ({
    unit: 'year' as const,
    count,
    approximateMs: count * 365.25 * day,
  })),
];
const fields = (time: number, zone: TimelineZone) => {
  const date = new Date(time);
  return zone === 'UTC'
    ? {
        year: date.getUTCFullYear(),
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate(),
        hour: date.getUTCHours(),
        minute: date.getUTCMinutes(),
        second: date.getUTCSeconds(),
      }
    : {
        year: date.getFullYear(),
        month: date.getMonth() + 1,
        day: date.getDate(),
        hour: date.getHours(),
        minute: date.getMinutes(),
        second: date.getSeconds(),
      };
};
const pad = (value: number): string => String(value).padStart(2, '0');
const offset = (time: number, zone: TimelineZone): string => {
  const minutes = zone === 'UTC' ? 0 : -new Date(time).getTimezoneOffset();
  return `UTC${minutes < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(minutes) / 60))}:${pad(Math.abs(minutes) % 60)}`;
};

/** Formats the complete date, milliseconds, and unambiguous UTC offset.
 * @param time Absolute timestamp in milliseconds.
 * @param zone Display time zone.
 * @param locale Locale for the readable date and time.
 * @returns Full timestamp for value labels and accessible names. */
export const formatTimelineTime = (
  time: number,
  zone: TimelineZone,
  locale: string
): string =>
  `${new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23', ...(zone === 'UTC' ? { timeZone: 'UTC' } : {}) }).format(time)} ${offset(time, zone)}`;

const floor = (time: number, interval: Interval, zone: TimelineZone): Date => {
  const date = new Date(time),
    utc = zone === 'UTC',
    { unit, count } = interval;
  if (unit === 'second')
    date.setTime(Math.floor(time / (count * second)) * count * second);
  else if (unit === 'minute') {
    if (utc)
      date.setUTCMinutes(
        Math.floor(date.getUTCMinutes() / count) * count,
        0,
        0
      );
    else date.setMinutes(Math.floor(date.getMinutes() / count) * count, 0, 0);
  } else if (unit === 'hour') {
    if (utc)
      date.setUTCHours(Math.floor(date.getUTCHours() / count) * count, 0, 0, 0);
    else date.setHours(Math.floor(date.getHours() / count) * count, 0, 0, 0);
  } else if (utc) {
    date.setUTCHours(0, 0, 0, 0);
    if (unit === 'day')
      date.setUTCDate(Math.floor((date.getUTCDate() - 1) / count) * count + 1);
    else {
      date.setUTCDate(1);
      date.setUTCMonth(
        unit === 'year' ? 0 : Math.floor(date.getUTCMonth() / count) * count
      );
      if (unit === 'year')
        date.setUTCFullYear(Math.floor(date.getUTCFullYear() / count) * count);
    }
  } else {
    date.setHours(0, 0, 0, 0);
    if (unit === 'day')
      date.setDate(Math.floor((date.getDate() - 1) / count) * count + 1);
    else {
      date.setDate(1);
      date.setMonth(
        unit === 'year' ? 0 : Math.floor(date.getMonth() / count) * count
      );
      if (unit === 'year')
        date.setFullYear(Math.floor(date.getFullYear() / count) * count);
    }
  }
  return date;
};
const advance = (date: Date, interval: Interval, zone: TimelineZone): void => {
  const { unit, count } = interval;
  // Hour ticks advance in elapsed time so both occurrences of a repeated local hour exist.
  if (unit === 'second' || unit === 'minute' || unit === 'hour')
    date.setTime(date.getTime() + interval.approximateMs);
  else if (zone === 'UTC') {
    if (unit === 'day') date.setUTCDate(date.getUTCDate() + count);
    else if (unit === 'month') date.setUTCMonth(date.getUTCMonth() + count);
    else date.setUTCFullYear(date.getUTCFullYear() + count);
  } else {
    if (unit === 'day') date.setDate(date.getDate() + count);
    else if (unit === 'month') date.setMonth(date.getMonth() + count);
    else date.setFullYear(date.getFullYear() + count);
  }
};

/** Generates non-overlapping calendar labels without changing the selection step.
 * @param options Range, actual width, zone, and current-time label.
 * @returns Sorted marks, with the real current instant taking precedence on overlap.
 * @throws RangeError If the axis is invalid or reversed. */
export const legacyTimelineMarks = ({
  range,
  width,
  now,
  zone,
  nowLabel,
}: TimelineMarkOptions): readonly TimelineMark[] => {
  const { startUtcTimeMs: start, endUtcTimeMs: end } = range,
    span = end - start;
  if (
    !Number.isFinite(new Date(start).getTime()) ||
    !Number.isFinite(new Date(end).getTime()) ||
    span < 0
  )
    throw new RangeError('Invalid timeline range');
  if (!Number.isFinite(width) || width <= 0) return [];
  const minimum = span > 60 * day ? 28 * day : span > 2 * day ? day : second;
  const desired = span / Math.max(1, Math.floor(width / 105));
  const interval =
    intervals.find(
      (value) => value.approximateMs >= Math.max(minimum, desired)
    ) ?? intervals[intervals.length - 1];
  const times: number[] = [];
  const date = floor(start, interval, zone);
  for (let i = 0; i < 1000 && date.getTime() <= end; i++) {
    if (date.getTime() >= start) times.push(date.getTime());
    advance(date, interval, zone);
  }
  if (!times.length) times.push(start);
  const sameClock = new Map<string, number>();
  for (const time of times) {
    const f = fields(time, zone),
      key = `${f.year}/${f.month}/${f.day} ${f.hour}:${f.minute}:${f.second}`;
    sameClock.set(key, (sameClock.get(key) ?? 0) + 1);
  }
  let lastDate = '';
  let lastYear = fields(start, zone).year;
  const labels = times.map((time) => {
    const f = fields(time, zone),
      dateKey = `${f.year}/${f.month}/${f.day}`;
    const clockKey = `${dateKey} ${f.hour}:${f.minute}:${f.second}`;
    let label: string;
    if (interval.unit === 'year') label = `${f.year}`;
    else if (interval.unit === 'month') label = `${f.year}/${f.month}`;
    else if (interval.unit === 'day')
      label = `${f.year !== lastYear ? `${f.year}/` : ''}${f.month}/${f.day}`;
    else {
      label = `${pad(f.hour)}:${pad(f.minute)}${interval.unit === 'second' ? `:${pad(f.second)}` : ''}`;
      if (lastDate !== dateKey)
        label = `${f.year !== fields(start, zone).year ? `${f.year}/` : ''}${f.month}/${f.day} ${label}`;
      if ((sameClock.get(clockKey) ?? 0) > 1) label += ` ${offset(time, zone)}`;
    }
    lastDate = dateKey;
    lastYear = f.year;
    return { value: time, label };
  });
  const positioned = ({
    value,
    label,
  }: {
    value: number;
    label: string;
  }): TimelineMark => {
    const labelWidth = Math.min(
      width,
      [...label].reduce((sum, c) => sum + (c.charCodeAt(0) > 255 ? 10 : 6.2), 0)
    );
    const x = span ? ((value - start) / span) * width : 0;
    const align =
      x < labelWidth / 2
        ? 'start'
        : x + labelWidth / 2 > width
          ? 'end'
          : 'center';
    return { value, label, labelWidth, align };
  };
  const bounds = (mark: TimelineMark): readonly [number, number] => {
    const x = span ? ((mark.value - start) / span) * width : 0;
    const left =
      x -
      (mark.align === 'start'
        ? 0
        : mark.align === 'end'
          ? mark.labelWidth
          : mark.labelWidth / 2);
    return [left, left + mark.labelWidth];
  };
  const present =
    now >= start && now <= end
      ? positioned({ value: now, label: nowLabel })
      : null;
  const result: TimelineMark[] = [];
  let right = -Infinity;
  for (const label of labels) {
    const mark = positioned(label),
      [left, end] = bounds(mark);
    if (present) {
      const [currentLeft, currentRight] = bounds(present);
      if (end + 8 > currentLeft && left - 8 < currentRight) continue;
    }
    if (left >= 0 && end <= width && left - right >= 8) {
      result.push(mark);
      right = end;
    }
  }
  if (present) result.push(present);
  return result.sort((a, b) => a.value - b.value);
};

/** Original calendar/label boundary before numeric layout.
 * @param options Legacy options. @returns Unpositioned candidates in their original order. */
export const legacyMarkCandidates = ({
  range,
  width,
  now: _now,
  zone,
  nowLabel: _nowLabel,
}: TimelineMarkOptions) => {
  const { startUtcTimeMs: start, endUtcTimeMs: end } = range,
    span = end - start;
  if (
    !Number.isFinite(new Date(start).getTime()) ||
    !Number.isFinite(new Date(end).getTime()) ||
    span < 0
  )
    throw new RangeError('Invalid timeline range');
  if (!Number.isFinite(width) || width <= 0) return [];
  const minimum = span > 60 * day ? 28 * day : span > 2 * day ? day : second;
  const desired = span / Math.max(1, Math.floor(width / 105));
  const interval =
    intervals.find(
      (value) => value.approximateMs >= Math.max(minimum, desired)
    ) ?? intervals[intervals.length - 1];
  const times: number[] = [];
  const date = floor(start, interval, zone);
  for (let i = 0; i < 1000 && date.getTime() <= end; i++) {
    if (date.getTime() >= start) times.push(date.getTime());
    advance(date, interval, zone);
  }
  if (!times.length) times.push(start);
  const sameClock = new Map<string, number>();
  for (const time of times) {
    const f = fields(time, zone),
      key = `${f.year}/${f.month}/${f.day} ${f.hour}:${f.minute}:${f.second}`;
    sameClock.set(key, (sameClock.get(key) ?? 0) + 1);
  }
  let lastDate = '';
  let lastYear = fields(start, zone).year;
  const labels = times.map((time) => {
    const f = fields(time, zone),
      dateKey = `${f.year}/${f.month}/${f.day}`;
    const clockKey = `${dateKey} ${f.hour}:${f.minute}:${f.second}`;
    let label: string;
    if (interval.unit === 'year') label = `${f.year}`;
    else if (interval.unit === 'month') label = `${f.year}/${f.month}`;
    else if (interval.unit === 'day')
      label = `${f.year !== lastYear ? `${f.year}/` : ''}${f.month}/${f.day}`;
    else {
      label = `${pad(f.hour)}:${pad(f.minute)}${interval.unit === 'second' ? `:${pad(f.second)}` : ''}`;
      if (lastDate !== dateKey)
        label = `${f.year !== fields(start, zone).year ? `${f.year}/` : ''}${f.month}/${f.day} ${label}`;
      if ((sameClock.get(clockKey) ?? 0) > 1) label += ` ${offset(time, zone)}`;
    }
    lastDate = dateKey;
    lastYear = f.year;
    return { value: time, label };
  });
  return labels;
};

/** Original interval choice and keyboard step arithmetic.
 * @param start Original range start. @param end Original range end.
 * @param width CSS axis width. @returns Enabled, unit, count, approximate milliseconds, shift step. */
export const legacyMarkPlan = (
  start: number,
  end: number,
  width: number
): number[] => {
  const span = end - start;
  if (
    !Number.isFinite(new Date(start).getTime()) ||
    !Number.isFinite(new Date(end).getTime()) ||
    span < 0
  )
    throw new RangeError('Invalid timeline range');
  const shiftStep = Math.max(1, Math.floor(span / 100));
  if (!Number.isFinite(width) || width <= 0) return [0, 0, 0, 0, shiftStep];
  const minimum = span > 60 * day ? 28 * day : span > 2 * day ? day : second;
  const desired = span / Math.max(1, Math.floor(width / 105));
  const interval =
    intervals.find(
      (value) => value.approximateMs >= Math.max(minimum, desired)
    ) ?? intervals[intervals.length - 1];
  return [
    1,
    ['second', 'minute', 'hour', 'day', 'month', 'year'].indexOf(interval.unit),
    interval.count,
    interval.approximateMs,
    shiftStep,
  ];
};

/** Original sequential code-point width expression.
 * @param text Label string. @param width Positive finite axis width. @returns Clipped width. */
export const legacyMarkWidth = (text: string, width: number): number =>
  Math.min(
    width,
    [...text].reduce((sum, c) => sum + (c.charCodeAt(0) > 255 ? 10 : 6.2), 0)
  );

/** Original greedy positioning with candidate identity retained for comparison.
 * @param start Original start. @param end Original end. @param width CSS width.
 * @param now Actual current instant. @param labels Original input order.
 * @param nowLabel Current-instant label. @returns Sorted native-format rows. */
export const legacyMarkLayout = (
  start: number,
  end: number,
  width: number,
  now: number,
  labels: readonly { value: number; label: string }[],
  nowLabel: string
): number[][] => {
  if (
    !Number.isFinite(new Date(start).getTime()) ||
    !Number.isFinite(new Date(end).getTime()) ||
    end < start
  )
    throw new RangeError('Invalid timeline range');
  if (!Number.isFinite(width) || width <= 0) return [];
  const span = end - start;
  const positioned = (
    value: number,
    label: string,
    index: number
  ): number[] => {
    const labelWidth = Math.min(
      width,
      [...label].reduce((sum, c) => sum + (c.charCodeAt(0) > 255 ? 10 : 6.2), 0)
    );
    const x = span ? ((value - start) / span) * width : 0;
    const align = x < labelWidth / 2 ? 0 : x + labelWidth / 2 > width ? 2 : 1;
    return [index, value, labelWidth, align];
  };
  const bounds = (mark: number[]): readonly [number, number] => {
    const x = span ? ((mark[1] - start) / span) * width : 0;
    const left =
      x - (mark[3] === 0 ? 0 : mark[3] === 2 ? mark[2] : mark[2] / 2);
    return [left, left + mark[2]];
  };
  const present =
    now >= start && now <= end
      ? positioned(now, nowLabel, labels.length)
      : null;
  const result: number[][] = [];
  let right = -Infinity;
  for (let index = 0; index < labels.length; index++) {
    const label = labels[index],
      mark = positioned(label.value, label.label, index),
      [left, end] = bounds(mark);
    if (present) {
      const [currentLeft, currentRight] = bounds(present);
      if (end + 8 > currentLeft && left - 8 < currentRight) continue;
    }
    if (left >= 0 && end <= width && left - right >= 8) {
      result.push(mark);
      right = end;
    }
  }
  if (present) result.push(present);
  return result.sort((a, b) => a[1] - b[1]);
};
