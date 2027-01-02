/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export interface PropertyReport {
  onDiagnostic?: (message: string) => void;
  examples?: Set<number>;
  suppressed?: boolean;
}

// On-demand properties can be read repeatedly and shared by many occurrences.
// Keep only the first ten distinct record numbers per load, then issue one
// final notice. Key by the load's entity table so early, final and shallow-copy
// stores of one load share a report, while separate loads of the same source
// keep their own callback and cap without retaining old loads.
const reports = new WeakMap<object, PropertyReport>();

function reportKey(store: { entities?: object }): object {
  return store.entities ?? store;
}

export function startPropertyReports(
  store: { entities?: object },
  onDiagnostic?: (message: string) => void,
): PropertyReport {
  const report: PropertyReport = { onDiagnostic };
  reports.set(reportKey(store), report);
  return report;
}

export function sharePropertyReports(
  store: { entities?: object },
  report: PropertyReport,
): void {
  reports.set(reportKey(store), report);
}

export function reportNominalReference(
  store: { entities?: object },
  id: number,
  name: unknown,
  target: number,
): void {
  const key = reportKey(store);
  let report = reports.get(key);
  if (!report) reports.set(key, report = {});
  if (report.suppressed) return;
  const examples = report.examples ??= new Set<number>();
  if (examples.has(id)) return;
  let message: string;
  if (examples.size === 10) {
    report.suppressed = true;
    message = 'Further warnings about unreadable NominalValue references suppressed.';
  } else {
    examples.add(id);
    const label = typeof name === 'string' ? ' ' + name.slice(0, 120) : '';
    message = `#${id}${label}: NominalValue is unreadable. Found a reference to #${target} instead of an IfcValue.`;
  }
  console.warn(`[IfcParser] ${message}`);
  report.onDiagnostic?.(message);
}
