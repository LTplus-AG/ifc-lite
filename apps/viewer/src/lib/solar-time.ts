/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export const MS_PER_MIN = 60_000;
export const MS_PER_DAY = 86_400_000;

/** Longitude → display offset in minutes (local solar time), or 0 for UTC. */
export function solarDisplayOffsetMinutes(useLocal: boolean, longitude: number | undefined): number {
  if (!useLocal || longitude === undefined) return 0;
  return Math.round((longitude / 15) * 60);
}

export interface StudyClock {
  date(ms: number): string;
  time(ms: number): string;
  compose(date: string, time: string): number | null;
  bounds(ms: number): [number, number];
  label(ms: number): string;
}

type ClockState = {
  solarClockMode: 'site' | 'solar' | 'utc';
  solarTimeZone: string | null;
  solarTimeZoneOverride: string | null;
  solarSunInfo: { longitude: number } | null;
};

function utcWallTime(date: string, time: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const ms = Date.parse(`${date}T${time}:00Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 16) !== `${date}T${time}`) return null;
  return ms;
}

function fixedClock(offset: number, label: string): StudyClock {
  return {
    date: (ms) => new Date(ms + offset).toISOString().slice(0, 10),
    time: (ms) => new Date(ms + offset).toISOString().slice(11, 16),
    compose: (date, time) => {
      const wall = utcWallTime(date, time);
      return wall === null ? null : wall - offset;
    },
    bounds: (ms) => {
      const start = Math.floor((ms + offset) / MS_PER_DAY) * MS_PER_DAY - offset;
      return [start, start + MS_PER_DAY];
    },
    label: () => label,
  };
}

const utcClock = fixedClock(0, 'UTC');

function civilClock(formatter: Intl.DateTimeFormat): StudyClock {
  function read(ms: number) {
    const parts = new Map(formatter.formatToParts(ms).map(({ type, value }) => [type, value]));
    const value = Number(parts.get('year'));
    const year = parts.get('era') === 'BC' ? 1 - value : value;
    // Offset probes can cross into year 10000, which requires signed ISO notation.
    const isoYear = year >= 0 && year <= 9999 ? String(year).padStart(4, '0')
      : (year < 0 ? '-' : '+') + String(Math.abs(year)).padStart(6, '0');
    const date = `${isoYear}-${parts.get('month')}-${parts.get('day')}`;
    return { date, time: `${parts.get('hour')}:${parts.get('minute')}`, parts };
  }

  function offsetAt(ms: number): number {
    const { date, time, parts } = read(ms);
    return Date.parse(`${date}T${time}:${parts.get('second')}Z`) - ms;
  }

  function exactInstant(wall: number, latest = false): number | null {
    // Probe both sides of a transition. Both offsets can match during an
    // overlap, in which case the earlier instant wins.
    const offsets = [offsetAt(wall - MS_PER_DAY), offsetAt(wall), offsetAt(wall + MS_PER_DAY)];
    let match: number | null = null;
    for (const offset of new Set(offsets)) {
      const candidate = wall - offset;
      if (candidate + offsetAt(candidate) === wall && (match === null || (latest ? candidate > match : candidate < match))) {
        match = candidate;
      }
    }
    return match;
  }

  function dayStart(wall: number): number {
    const exact = exactInstant(wall);
    if (exact !== null) return exact;

    // Midnight may be skipped. Find the first instant on or after the
    // requested calendar date, including when an entire date was skipped.
    const date = utcClock.date(wall);
    let low = wall - 2 * MS_PER_DAY;
    let high = wall + 2 * MS_PER_DAY;
    while (high - low > 1) {
      const mid = Math.floor((high + low) / 2);
      if (read(mid).date < date) low = mid;
      else high = mid;
    }
    return high;
  }

  function civilBounds(ms: number): [number, number] {
    const date = read(ms).date;
    const wall = Date.parse(`${date}T00:00:00Z`);
    const start = dayStart(wall);
    const end = dayStart(wall + MS_PER_DAY);

    // A rollback shortly after midnight can briefly enter the next date,
    // return to this one, then cross midnight a second time (#13845).
    // Keep the cache and playback within the contiguous span containing ms.
    const midnight = ms >= end ? end : start;
    const later = exactInstant(ms >= end ? wall + MS_PER_DAY : wall, true);
    if (later === null || later === midnight || read(later - 1).date === read(midnight).date) {
      return [start, end]; // Ordinary repeated hours stay in the same day.
    }
    if (ms >= later) return [later, end];
    let low = midnight;
    let high = later - 1;
    const firstDate = read(midnight).date;
    while (high - low > 1) {
      const mid = Math.floor((high + low) / 2);
      if (read(mid).date === firstDate) low = mid;
      else high = mid;
    }
    return ms >= end ? [high, later] : [start, high];
  }

  let lastBounds: [number, number] | undefined;
  return {
    date: (ms) => read(ms).date,
    time: (ms) => read(ms).time,
    compose: (date, time) => {
      const wall = utcWallTime(date, time);
      return wall === null ? null : exactInstant(wall);
    },
    bounds: (ms) => {
      if (!lastBounds || ms < lastBounds[0] || ms >= lastBounds[1]) {
        lastBounds = civilBounds(ms);
      }
      return [...lastBounds];
    },
    label: (ms) => read(ms).parts.get('timeZoneName') ?? formatter.resolvedOptions().timeZone,
  };
}

const civilClocks = new Map<string, StudyClock>();

function clockForZone(zone: string): StudyClock {
  const cached = civilClocks.get(zone);
  if (cached) return cached;
  try {
    const clock = civilClock(new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      year: 'numeric',
      era: 'short',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    }));
    civilClocks.set(zone, clock);
    return clock;
  } catch (error) {
    if (error instanceof RangeError) return utcClock;
    throw error;
  }
}

export function studyClock(state: ClockState): StudyClock {
  if (state.solarClockMode === 'solar') {
    const offset = solarDisplayOffsetMinutes(true, state.solarSunInfo?.longitude);
    return fixedClock(offset * MS_PER_MIN, 'Solar time');
  }
  const zone = state.solarTimeZoneOverride ?? state.solarTimeZone;
  return state.solarClockMode === 'site' && zone ? clockForZone(zone) : utcClock;
}

/** Advance along ordered, disjoint intervals, skipping the gaps between them. */
export function advanceSolarIntervals(
  ms: number,
  step: number,
  intervals: readonly (readonly [number, number])[],
): number {
  let length = 0;
  let elapsed = 0;
  for (const [start, end] of intervals) {
    length += end - start;
    elapsed += Math.max(0, Math.min(ms, end) - start);
  }
  if (length === 0) return ms;
  let remaining = (elapsed + step % length) % length;
  if (remaining < 0) remaining += length;
  for (const [start, end] of intervals) {
    if (remaining < end - start) return Math.floor(start + remaining);
    remaining -= end - start;
  }
  return ms;
}

export function advanceSolarYear(clock: StudyClock, ms: number, days: number, time: string): number {
  const wallDay = Date.parse(`${clock.date(ms)}T00:00:00Z`);
  const year = new Date(wallDay).getUTCFullYear();
  const yearStart = Date.parse(`${String(year).padStart(4, '0')}-01-01T00:00:00Z`);
  const yearEnd = new Date(yearStart).setUTCFullYear(year + 1);
  const yearLength = (yearEnd - yearStart) / MS_PER_DAY;
  const dayIndex = ((wallDay - yearStart) / MS_PER_DAY + days % yearLength + yearLength) % yearLength;
  const target = yearStart + dayIndex * MS_PER_DAY;
  const exact = clock.compose(utcClock.date(target), time);
  if (exact !== null) return exact;

  // Search in playback order so a skipped date cannot send reverse playback
  // back to its starting instant. Check hours first so a skipped
  // calendar date does not require composing all 1,440 missing minutes.
  const tick = days < 0 ? -MS_PER_MIN : MS_PER_MIN;
  const wallTime = Date.parse(`${utcClock.date(target)}T${time}:00Z`);
  // Wrap both the coarse probe and each minute refined across New Year.
  const resolve = (wall: number) => {
    const span = yearEnd - yearStart;
    const wrapped = yearStart + ((wall - yearStart + span) % span);
    return clock.compose(utcClock.date(wrapped), utcClock.time(wrapped));
  };
  for (let hours = 1; hours <= 48; hours++) {
    const probe = wallTime + hours * 60 * tick;
    if (resolve(probe) === null) continue;
    for (let offset = 59; offset >= 0; offset--) {
      const minute = probe - offset * tick;
      const resolved = resolve(minute);
      if (resolved !== null) return resolved;
    }
  }
  return ms;
}

/** Epoch ms shifted into the display frame (UTC + offset). */
export function toSolarDisplay(ms: number, offsetMin: number): Date {
  return new Date(ms + offsetMin * MS_PER_MIN);
}

/** "YYYY-MM-DD" of the display-frame day for an instant. */
export function toSolarDateInputValue(ms: number, offsetMin: number): string {
  const d = toSolarDisplay(ms, offsetMin);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${d.getUTCFullYear()}-${mm}-${dd}`;
}

/** Minutes since midnight in the display frame. */
export function solarMinutesOfDay(ms: number, offsetMin: number): number {
  const d = toSolarDisplay(ms, offsetMin);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/** Compose an absolute UTC epoch from a display-frame date string + minutes. */
export function composeSolarMs(dateStr: string, minutes: number, offsetMin: number): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  const displayMs = Date.UTC(y, (m ?? 1) - 1, d ?? 1, Math.floor(minutes / 60), minutes % 60, 0);
  return displayMs - offsetMin * MS_PER_MIN;
}

/** Epoch ms → "HH:MM" in the display frame. */
export function formatSolarTime(ms: number | null, offsetMin: number): string {
  if (ms === null) return '—';
  const d = toSolarDisplay(ms, offsetMin);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}
