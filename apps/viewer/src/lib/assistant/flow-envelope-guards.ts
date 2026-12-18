/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shared runtime narrowing guards for Assistant Flow envelopes (#13379). */

import type { FlowNode, InputKind, Lacing, TrackingMode } from '@ifc-lite/flow';

export type FlowNodeUpdatePatch = Partial<Pick<FlowNode, 'label' | 'lacing' | 'tracking' | 'trackingKey'>>;

const LACINGS: Readonly<Record<Lacing, true>> = {
  shortest: true,
  longest: true,
  cross: true,
};

const TRACKINGS: Readonly<Record<TrackingMode, true>> = {
  update: true,
  replace: true,
  disabled: true,
};

const INPUT_KINDS: Readonly<Record<InputKind, true>> = {
  scalar: true,
  enum: true,
  entitySet: true,
  storey: true,
  file: true,
  files: true,
  table: true,
};

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

export function isBoundedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

export function isFlowPosition(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2
    && value.every((coord) => typeof coord === 'number' && Number.isFinite(coord) && Math.abs(coord) <= 100_000);
}

export function isLacing(value: unknown): value is Lacing {
  return typeof value === 'string' && Object.hasOwn(LACINGS, value);
}

export function isTrackingMode(value: unknown): value is TrackingMode {
  return typeof value === 'string' && Object.hasOwn(TRACKINGS, value);
}

export function isInputKind(value: unknown): value is InputKind {
  return typeof value === 'string' && Object.hasOwn(INPUT_KINDS, value);
}

export function hasExactKeys(value: Record<string, unknown>, names: readonly string[]): boolean {
  return Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name));
}

export function hasOnlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  required: readonly string[] = [],
): boolean {
  return Object.keys(value).every((key) => allowed.includes(key))
    && required.every((key) => Object.hasOwn(value, key));
}

/** Narrow an `updateNode` patch record, rejecting unknown keys or mistyped values. */
export function parseNodeUpdatePatch(value: unknown): FlowNodeUpdatePatch | null {
  if (!isPlainRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.length === 0 || !hasOnlyKeys(value, ['label', 'lacing', 'tracking', 'trackingKey'])) return null;
  const patch: { label?: string; lacing?: Lacing; tracking?: TrackingMode; trackingKey?: string } = {};
  if (Object.hasOwn(value, 'label')) {
    if (typeof value.label !== 'string') return null;
    patch.label = value.label;
  }
  if (Object.hasOwn(value, 'lacing')) {
    if (!isLacing(value.lacing)) return null;
    patch.lacing = value.lacing;
  }
  if (Object.hasOwn(value, 'tracking')) {
    if (!isTrackingMode(value.tracking)) return null;
    patch.tracking = value.tracking;
  }
  if (Object.hasOwn(value, 'trackingKey')) {
    if (typeof value.trackingKey !== 'string' || value.trackingKey.length === 0) return null;
    patch.trackingKey = value.trackingKey;
  }
  return patch;
}
