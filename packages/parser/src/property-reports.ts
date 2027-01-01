/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcSourceBytes } from './source-bytes.js';

interface Reports {
  onDiagnostic?: (message: string) => void;
  examples?: Set<number>;
  suppressed?: boolean;
}

// On-demand properties can be read repeatedly and shared by many occurrences.
// Keep only the first ten distinct record numbers, then issue one final notice.
const reports = new WeakMap<IfcSourceBytes, Reports>();

export function startPropertyReports(source: IfcSourceBytes, onDiagnostic?: (message: string) => void): void {
  reports.set(source, { onDiagnostic });
}

export function reportNominalReference(source: IfcSourceBytes, id: number, name: unknown, target: number): void {
  let report = reports.get(source);
  if (!report) reports.set(source, report = {});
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
