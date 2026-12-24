/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { detectFormat } from '@ifc-lite/parser';
import { FORMAT_HEAD_BYTES, headIsZip } from './sourceBuffers';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { resolve as t } from '@/i18n/registry';
import { inspectLocalIfcAdmission, localIfcBudget, localIfcWorkingSet } from './localIfcAdmission';
import { supportsWasmSimd } from '@/lib/wasm-simd-support';
import { nonModelContentMessage } from '@/lib/non-model-reasons';

/** Consent belongs to one load, never to a later file/pairing/session. An
 * unwrapped source larger than the approved input needs a fresh decision. */
export function createLocalIfcAdmission(options: {
  tryServer: () => Promise<boolean>; isCurrent: () => boolean;
  onCancel: () => void; signal: AbortSignal;
  /** Dense-geometry share of this load's source, once sampled (#10264). */
  denseShare?: () => number | undefined;
}): (bytes: number) => Promise<boolean> {
  let approvedBytes = -1;
  return async bytes => {
    if (!options.isCurrent()) return false;
    let warning;
    try { warning = inspectLocalIfcAdmission(bytes, undefined, options.denseShare?.()); }
    catch (refusal) {
      if (await options.tryServer()) return false;
      if (!options.isCurrent()) return false;
      throw refusal;
    }
    if (!warning || bytes <= approvedBytes) return true;
    if (await options.tryServer() || !options.isCurrent()) return false;
    const agreed = await confirmDialog({
      title: t('viewerShell.localIfcMemory.title'), confirmLabel: t('viewerShell.localIfcMemory.continue'),
      description: t('viewerShell.localIfcMemory.description', { estimated: warning.estimatedGiB.toFixed(1) }),
      signal: options.signal,
    });
    if (!options.isCurrent()) return false;
    if (!agreed) { options.onCancel(); return false; }
    approvedBytes = bytes;
    return true;
  };
}

/** Whether the geometry density could change the decision: a load that fits even at the dense
 * rate, or fails even at the size-only rate, is decided without sampling, so ordinary loads read
 * nothing past the header (#6431). */
function densityCanDecide(bytes: number): boolean {
  const { budget } = localIfcBudget();
  return localIfcWorkingSet(bytes, 0) <= budget && localIfcWorkingSet(bytes, 1) > budget;
}

/** True when `head` begins with a plain UTF-8/ASCII `ISO-10303-21;` STEP header (never an HTML/JSON/XML/UTF-16 error). */
function isPlainUtf8StepHead(head: ArrayBuffer): boolean {
  const bytes = new Uint8Array(head);
  let i = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3;
  while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) i++;
  if (i + 13 > bytes.length) return false;
  const tag = String.fromCharCode(
    bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3], bytes[i + 4], bytes[i + 5], bytes[i + 6],
    bytes[i + 7], bytes[i + 8], bytes[i + 9], bytes[i + 10], bytes[i + 11], bytes[i + 12],
  ).toUpperCase();
  return tag === 'ISO-10303-21;';
}

/** Inspect only the header before a primary scene reset or a cold-tier change. */
export async function preflightLocalIfcSource(file: File, options: {
  admit: (bytes: number, head: ArrayBuffer) => Promise<boolean>; isCurrent: () => boolean;
  onFailure: (error: unknown) => unknown; finish: () => void;
}): Promise<ArrayBuffer | null> {
  try {
    const head = await file.slice(0, FORMAT_HEAD_BYTES).arrayBuffer();
    if (!options.isCurrent()) { options.finish(); return null; }
    const format = detectFormat(head);
    if (format === 'ifc' && isPlainUtf8StepHead(head)) {
      if (!await options.admit(file.size, head) || !options.isCurrent()) {
        options.finish(); return null;
      }
      return head;
    }
    const { nonModelContentReason, textStartsLikeStep } = await import('./nonModelContent');
    if (!options.isCurrent()) { options.finish(); return null; }
    const unknownIfc = format === 'unknown' && (/\.(ifc|ifczip|ifcxml)$/i.test(file.name) || textStartsLikeStep(new TextDecoder().decode(head)));
    if (!options.isCurrent()) { options.finish(); return null; }
    // An error response saved or served as a model is refused here, before the primary reset (#9523).
    const nonModel = await nonModelContentReason(file, head);
    if (nonModel) throw new Error(nonModelContentMessage(nonModel));
    if (!options.isCurrent() || ((format === 'ifc' || unknownIfc || headIsZip(head)) && !await options.admit(file.size, head))) {
      options.finish(); return null;
    }
    return head;
  } catch (error) {
    if (options.isCurrent()) await options.onFailure(error);
    options.finish(); return null;
  }
}

/** Keep the loader's pre-reset and server-fallback phases on one decision owner. */
export function createLocalIfcLoadAdmission(file: File, options: {
  isCurrent: () => boolean; signal: AbortSignal;
  onCancel: () => void; onFailure: (error: unknown) => unknown; finish: () => void;
}) {
  let server: (bytes: number) => Promise<boolean> = async () => false;
  let sourceAllowsServer = true;
  let archiveModelBytes: number | undefined;
  let denseShare: number | undefined;
  let preflight: Promise<ArrayBuffer | null> | undefined;
  const admit = createLocalIfcAdmission({ ...options, denseShare: () => denseShare, tryServer: () => sourceAllowsServer ? server(Math.max(file.size, archiveModelBytes ?? 0)) : Promise.resolve(false) });
  return {
    admit,
    allowsServer: () => sourceAllowsServer,
    setServer: (attempt: (bytes: number) => Promise<boolean>) => { server = attempt; },
    archiveModelLimit: () => archiveModelBytes,
    preflight: () => preflight ??= preflightLocalIfcSource(file, { ...options, admit: async (bytes, head) => {
      if (headIsZip(head)) {
        // Small legacy ZIP layouts stay local with a hard extraction cap, never a guessed server route.
        const archive = await (await import('./archiveServerAdmission')).inspectIfcArchiveAdmission(file) ?? (file.size <= 1024 * 1024
          ? { modelBytes: 64 * 1024 * 1024, allowsServer: false } : null);
        if (!archive) throw new RangeError('Cannot safely inspect this IFC ZIP model size within the archive metadata limit. Extract the IFC before opening it, or use the native CLI/server.');
        sourceAllowsServer = archive.allowsServer;
        archiveModelBytes = archive.modelBytes;
        bytes = Math.max(bytes, archiveModelBytes);
      } else if (supportsWasmSimd() && densityCanDecide(bytes)) {
        // Without SIMD admit refuses (or falls back to the server, #10784): sampling would be wasted.
        // A ZIP is still inspected above: that decides whether it may go to the server at all.
        // Bounded windows, each under 1 MiB. An unreadable sample keeps the size-only rate.
        denseShare = await import('./geometryDensity').then((m) => m.sampleDenseGeometryShare(file)).catch((error: unknown) => {
          console.warn('[loader] geometry density sample failed; admitting at the size-only rate:', error);
          return undefined;
        });
      }
      return admit(bytes);
    } }),
  };
}
