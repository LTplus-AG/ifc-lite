/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether a year fits a 4-digit IfcDateTime (#13128). Outside it,
 * `toISOString()` writes `+010000` or throws past the Date range, and a
 * local-time formatter writes `NaN`. A NaN year (an invalid Date) is outside.
 */
export function inScheduleYearRange(year: number): boolean {
  return year >= 0 && year <= 9999;
}

/** `ms` as ISO-8601 UTC, or null when it is not a time in years 0000-9999. */
export function epochToIsoInRange(ms: number): string | null {
  const d = new Date(ms);
  return inScheduleYearRange(d.getUTCFullYear()) ? d.toISOString() : null;
}
