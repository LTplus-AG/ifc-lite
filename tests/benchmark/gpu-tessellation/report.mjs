// SPDX-License-Identifier: MPL-2.0

import { classes } from './source.mjs';

export function createReport() {
  return {
    models: [], modelErrors: [], failures: [], timings: {},
    classes: Object.fromEntries(classes.map(name => [name, {
      seen: 0, accepted: 0, passed: 0, coveragePercent: null, equivalencePercent: null,
      rolloutEligible: false, cpuFallback: {}, descriptorKinds: {},
    }])),
  };
}

export function addModel(report, model, output) {
  report.models.push({ model, jobs: output.jobs });
  for (const row of output.rows) {
    const stats = report.classes[row.className];
    stats.seen++;
    if (row.fallback) {
      stats.cpuFallback[row.fallback] = (stats.cpuFallback[row.fallback] ?? 0) + 1;
    } else {
      stats.accepted++;
      if (!row.failures.length) stats.passed++;
      const group = [...new Set(row.descriptorKinds)].sort().join('+');
      const variant = stats.descriptorKinds[group] ??= { accepted: 0, passed: 0 };
      variant.accepted++;
      if (!row.failures.length) variant.passed++;
      for (const failure of row.failures) {
        report.failures.push({ model, expressId: row.expressId, className: row.className, descriptorKinds: row.descriptorKinds, ...failure });
      }
    }
  }
  for (const [name, input] of Object.entries(output.timing)) {
    const group = report.timings[name] ??= {
      elements: 0, cpuMs: input.cpuMs.map(() => 0), gpuMs: input.gpuMs.map(() => 0),
    };
    group.elements += input.elements;
    for (let i = 0; i < input.cpuMs.length; i++) {
      group.cpuMs[i] += input.cpuMs[i];
      group.gpuMs[i] += input.gpuMs[i];
    }
  }
}

export function evaluateGate(report, thresholds, expectedModels) {
  const failures = [];
  if (report.modelErrors.length) failures.push(`${report.modelErrors.length} model(s) could not be evaluated`);
  if (expectedModels !== undefined && report.models.length !== expectedModels) {
    failures.push(`Evaluated ${report.models.length} models, expected ${expectedModels}`);
  }
  if (!Object.values(report.classes).some(stats => stats.accepted)) failures.push('No products accepted by WebGPU');
  for (const [name, stats] of Object.entries(report.classes)) {
    const rule = thresholds[name];
    stats.coveragePercent = stats.seen ? 100 * stats.accepted / stats.seen : null;
    stats.equivalencePercent = stats.accepted ? 100 * stats.passed / stats.accepted : null;
    const adequateCoverage = stats.accepted >= (rule?.minAccepted ?? 1)
      && (stats.coveragePercent ?? 0) >= (rule?.minCoveragePercent ?? 0);
    stats.rolloutEligible = adequateCoverage && stats.accepted === stats.passed;
    if (rule && !stats.rolloutEligible) {
      failures.push(`${name}: ${stats.passed}/${stats.accepted} equivalent, ${stats.accepted}/${stats.seen} accepted`);
    }
  }
  return failures;
}

export function validateThresholds(thresholds) {
  if (!thresholds || typeof thresholds !== 'object' || Array.isArray(thresholds) || !Object.keys(thresholds).length) {
    throw new Error('Thresholds must specify at least one IFC class');
  }
  for (const [name, rule] of Object.entries(thresholds)) {
    if (!classes.includes(name) || !rule || typeof rule !== 'object'
      || !Number.isInteger(rule.minAccepted) || rule.minAccepted < 1
      || !Number.isFinite(rule.minCoveragePercent) || rule.minCoveragePercent < 0 || rule.minCoveragePercent > 100) {
      throw new Error(`Invalid threshold for ${name}`);
    }
  }
  return thresholds;
}
