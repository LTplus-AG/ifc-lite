/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { BimContext, EntityRef } from '@ifc-lite/sdk';
import type { HeadlessLikeBackend } from '@ifc-lite/mcp/browser';
import type { UseTranslationResult } from '@/i18n/useTranslation';
import type { TranslationKey } from '@/i18n';
import type { ViewerController } from './playground-viewer-types';
import { bcfExportFilename, sanitizeFilename } from '../../lib/export/download';
import { resolveRef as resolveModelRef } from '@/lib/agent-tools/refs';
import { playgroundModelHandle } from './playground-tool-host';

export interface LoadedPlaygroundModel {
  id: string;
  name: string;
  fileSize: number;
  /** Raw bytes — kept around so the geometry processor can re-parse on demand. */
  bytes: Uint8Array;
  store: IfcDataStore;
  bim: BimContext;
  backend: HeadlessLikeBackend;
}

export interface ToolDispatchResult {
  text: string;
  /** Re-resolved by the transcript renderer after a live locale switch. */
  textKey?: TranslationKey;
  structured: unknown;
  isError: boolean;
  errorCode?: string;
  hint?: string;
  hintKey?: TranslationKey;
  download?: {
    fileId: string;
    filename: string;
    mimeType: string;
    size: number;
    /** Short label for the download button, e.g. "Get .bcf", "Save IFC". */
    label: string;
  };
}

export interface DispatchContext {
  /** Conversation cancellation; completed mutations still return their real result. */
  signal?: AbortSignal;
  /** Refresh local model summaries after a successful entity mutation. */
  onModelChanged?: () => void;
  /** Inline 3D viewer controller. */
  viewer?: ViewerController | null;
  /** Open the inline viewer panel if it's collapsed. */
  openViewerPanel?: () => void;
  /** Optional federated models (model_id -> model). */
  registry?: Map<string, LoadedPlaygroundModel>;
  /** Resolve user-visible tool results in the viewer's active locale. */
  translate?: UseTranslationResult['t'];
}

export type ToolImplResult = {
  text: string;
  textKey?: TranslationKey;
  structured: unknown;
  download?: ToolDispatchResult['download'];
};

export type ToolImpl = (
  model: LoadedPlaygroundModel,
  args: Record<string, unknown>,
  ctx: DispatchContext,
) => Promise<ToolImplResult>;

export function resolveRef(m: LoadedPlaygroundModel, args: Record<string, unknown>): EntityRef {
  return resolveModelRef(playgroundModelHandle(m), args);
}

/**
 * Strip whatever extension the agent supplied (or any odd path components)
 * and force the canonical one for the artifact this tool actually produces.
 */
export function coerceFilename(
  raw: string | undefined,
  ext: 'ifc' | 'bcf' | 'csv' | 'json',
  fallbackBase: string,
): string {
  let base = (typeof raw === 'string' ? raw.split(/[\\/]/).pop() ?? '' : '').trim();
  if (!base) base = fallbackBase;
  base = base.replace(/\.(ifc|ifczip|bcfzip|bcf|zip|csv|json|tsv|xml|ids|gltf|glb|ifcx|pdf)$/i, '');
  base = sanitizeFilename(base, { fallback: fallbackBase });
  return ext === 'bcf' ? bcfExportFilename(base) : `${base}.${ext}`;
}

/** Tiny RFC4122-ish v4 UUID with fallback when crypto.randomUUID is absent. */
export function cryptoRandomUuid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}
