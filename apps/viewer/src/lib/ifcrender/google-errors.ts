/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ifcrenderEn } from '../../i18n/catalogues/ifcrender.en.js';

type Reason = Extract<keyof typeof ifcrenderEn, `ifcrender.googleError${string}`>;

// Match the whole metric name. Never display arbitrary suffixes, dimensions or IDs.
const metrics = new Set(['', 'paid_tier_', 'free_tier_'].flatMap(tier =>
  ['requests', 'input_token_count', 'output_token_count', 'images'].map(unit =>
    'generativelanguage.googleapis.com/generate_content_' + tier + unit)));
export class GoogleError extends Error {
  constructor(readonly reason: Reason, readonly seconds?: number, readonly diagnostics = '') {
    super(ifcrenderEn[reason]);
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? Object(value) : {};
}

function records(value: unknown) {
  return Array.isArray(value) ? value.map(record) : [];
}

function delay(value: unknown, duration = false) {
  if (typeof value !== 'string') return 0;
  // Retry-After can also be an absolute HTTP date. Require the canonical
  // wire format so Date.parse cannot reinterpret malformed numeric hints.
  if (!duration && value.length === 29) {
    const date = new Date(value);
    if (date.toUTCString() === value) return Math.max(0, Math.ceil((date.getTime() - Date.now()) / 1000));
  }
  // Display the hint only. Never schedule a retry. Parse the fraction
  // separately so even a nanosecond rounds up on long protobuf durations.
  const match = (duration ? /^(\d+)(?:\.(\d{1,9}))?s$/ : /^(\d+)$/).exec(value);
  if (!match) return 0;
  const seconds = Number(match[1]) + (/[1-9]/.test(match[2] ?? '') ? 1 : 0);
  return Number.isSafeInteger(seconds) ? seconds : 0;
}

// Never parse message, description, links, subject, or arbitrary metadata.
// A retry hint can accompany a zero or daily quota. It doesn't prove capacity.
export function rejection(response: Response, payload: unknown, requestedModel: string): GoogleError {
  const details = records(record(record(payload).error).details);
  const reasons = details.filter(d => d['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo')
    .map(d => d.reason);
  const status = response.status;
  if (status === 429) {
    const violations = details.filter(d => d['@type'] === 'type.googleapis.com/google.rpc.QuotaFailure')
      .flatMap(d => records(d.violations));
    const ids = violations.map(v => typeof v.quotaId === 'string' ? v.quotaId : '');
    const seconds = Math.max(delay(response.headers.get('Retry-After')),
      ...details.filter(d => d['@type'] === 'type.googleapis.com/google.rpc.RetryInfo').map(d => delay(d.retryDelay, true)));
    const names = new Set(violations.map(v => v.quotaMetric)
      .filter((metric): metric is string => typeof metric === 'string' && metrics.has(metric)));
    // Identify the actual request from our own configuration, even if Google
    // supplies an arbitrary model string or omits the dimension altogether.
    const diagnostics = [requestedModel, ...names].join(' · ');
    const limit = (reason: Reason) => new GoogleError(reason, seconds || undefined, diagnostics);
    if (violations.some(v => v.quotaValue === 0 || v.quotaValue === '0')) return limit('ifcrender.googleErrorZero');
    if (ids.some(id => /per[_ -]?day|daily/i.test(id))) return limit('ifcrender.googleErrorDay');
    if (ids.some(id => /per[_ -]?(minute|second)/i.test(id)) || reasons.includes('RATE_LIMIT_EXCEEDED')) {
      return limit('ifcrender.googleErrorRate');
    }
    if (violations.length || reasons.includes('QUOTA_EXCEEDED')) return limit('ifcrender.googleErrorQuota');
    return limit('ifcrender.googleErrorLimit');
  }
  if (status === 402 || reasons.includes('BILLING_DISABLED')) return new GoogleError('ifcrender.googleErrorBilling');
  if (status === 401 || reasons.includes('API_KEY_INVALID') || reasons.includes('API_KEY_EXPIRED')) {
    return new GoogleError('ifcrender.googleErrorKey');
  }
  if (status === 403 || reasons.includes('SERVICE_DISABLED')) return new GoogleError('ifcrender.googleErrorAccess');
  if (status === 404) return new GoogleError('ifcrender.googleErrorModel');
  if (status === 400 || status === 413) return new GoogleError('ifcrender.googleErrorInput');
  if (status === 503) return new GoogleError('ifcrender.googleErrorBusy');
  return new GoogleError('ifcrender.googleErrorUnknown');
}
