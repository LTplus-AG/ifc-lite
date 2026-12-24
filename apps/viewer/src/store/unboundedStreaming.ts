/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Capability guards for read-only unbounded local IFC streaming (#13165).
 *
 * Intentionally tiny and dependency-free so eager viewer modules (store slices,
 * ribbon tabs, command palette, export commands, HUD badge) can check streaming
 * capability without pulling any OPFS / worker / tiling runtime into startup.
 */

import type { TranslationKey } from '@/i18n';

export interface UnboundedStreamingModelLike {
  readonly id?: string;
  readonly name?: string;
  readonly fileSize?: number;
  readonly isUnboundedStreaming?: boolean;
}

/** True when any open model is backed by the read-only unbounded streaming pipeline. */
export function hasUnboundedStreamingModel(
  models: ReadonlyMap<string, UnboundedStreamingModelLike> | null | undefined,
): boolean {
  if (!models) return false;
  for (const model of models.values()) {
    if (model.isUnboundedStreaming) return true;
  }
  return false;
}

/** Return the active unbounded streaming model if one is open, else `null`. */
export function getUnboundedStreamingModel<T extends UnboundedStreamingModelLike>(
  models: ReadonlyMap<string, T> | null | undefined,
): T | null {
  if (!models) return null;
  for (const model of models.values()) {
    if (model.isUnboundedStreaming) return model;
  }
  return null;
}

/** True for the store of a streamed model. It answers by Express ID and cannot list the records of a type. */
export function isUnboundedStreamingStore(store: object | null | undefined): boolean {
  return !!store && 'isUnboundedStore' in store;
}

/** Why the schedule in a streamed file is not read, and none is generated from it (#14751). */
export const UNBOUNDED_SCHEDULE_REASON: TranslationKey = 'unboundedStreaming.schedule.reason';

/** Why no schedule is imported beside a streamed model: the export that would save it is refused (#14809). */
export const UNBOUNDED_SCHEDULE_IMPORT_REASON: TranslationKey = 'unboundedStreaming.schedule.importReason';

/** Tooltip / disabled reason for tools disabled in read-only streaming mode. */
export const UNBOUNDED_READ_ONLY_REASON: TranslationKey = 'unboundedStreaming.readOnlyReason';

/** Tooltip / disabled reason when federation is refused on an unbounded session. */
export const UNBOUNDED_FEDERATION_REASON: TranslationKey = 'unboundedStreaming.federationRefused';

/** Plain-text refusal used by non-React clash runner when invoked directly. */
export const UNBOUNDED_CLASH_REFUSAL_MESSAGE =
  'This model is open in read-only streaming mode. Clash detection is unavailable for large streamed IFC models.';

/** Plain-text refusal surfaced when adding a federated model while unbounded streaming is active. */
export const UNBOUNDED_FEDERATION_REFUSAL_MESSAGE =
  'Adding federated models is not supported while a large IFC model is open in read-only streaming mode.';

/** Formats a byte count in GiB / MiB for the read-only streaming HUD badge. */
export function formatStreamingFileSize(bytes: number | undefined): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return null;
  const gib = bytes / (1024 ** 3);
  if (gib >= 1) return `${gib.toFixed(gib >= 10 ? 1 : 2)} GiB`;
  const mib = bytes / (1024 ** 2);
  if (mib >= 1) return `${mib.toFixed(0)} MiB`;
  return null;
}
