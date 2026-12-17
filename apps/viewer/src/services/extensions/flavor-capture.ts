/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { BUILTIN_LENSES, type Lens } from '@ifc-lite/lens';
import type { Flavor } from '@ifc-lite/extensions';
import type { ExtensionHostService } from './host';
import { encodeSavedLens, migrateSavedLens } from '@/lib/lens/migrate-saved-lens';
import { AUTO_COLOR_FROM_LIST_ID } from '@/lib/lens/persistence';
import { serializeClashConfig } from '@/lib/clash/persistence.flavor';
import { useViewerStore } from '@/store';

function deepSame(x: unknown, y: unknown): boolean {
  if (Object.is(x, y)) return true;
  if (!x || !y || typeof x !== 'object' || typeof y !== 'object') return false;
  if (Array.isArray(x) !== Array.isArray(y)) return false;
  if (Array.isArray(x) && Array.isArray(y)) return x.length === y.length && x.every((v, i) => deepSame(v, y[i]));
  const ax = x as Record<string, unknown>, ay = y as Record<string, unknown>;
  const kx = Object.keys(ax).filter((k) => ax[k] !== undefined), ky = Object.keys(ay).filter((k) => ay[k] !== undefined);
  return kx.length === ky.length && kx.every((k) => Object.hasOwn(ay, k) && deepSame(ax[k], ay[k]));
}

function isModifiedFromBuiltin(lens: Pick<Lens, 'name' | 'rules' | 'autoColor' | 'capturedScope'>, original: Lens): boolean {
  return lens.name !== original.name || !deepSame(lens.rules, original.rules) || !deepSame(lens.autoColor, original.autoColor) || !deepSame(lens.capturedScope, original.capturedScope);
}
type FlavorJsonValue = Flavor['lenses'][number]['definition'];

function toJsonValue(value: unknown, seen = new Set<object>()): FlavorJsonValue {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'object') return null;
  if (seen.has(value)) throw new TypeError('Cannot snapshot circular flavor data.');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const items: FlavorJsonValue[] = [];
      for (let i = 0; i < value.length; i++) {
        items.push(i in value ? toJsonValue(value[i], seen) : null);
      }
      return items;
    }
    const entries: Array<[string, FlavorJsonValue]> = [];
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol') continue;
      entries.push([key, toJsonValue(entry, seen)]);
    }
    return Object.fromEntries(entries);
  } finally {
    seen.delete(value);
  }
}

function encodeFlavorLens(lens: Lens): Flavor['lenses'][number] {
  return { id: lens.id, name: lens.name ?? lens.id, definition: toJsonValue(encodeSavedLens(lens)) };
}

/** Custom lenses plus any built-in lens whose rules, name, auto-color, or scope were edited. */
export function selectCapturableLenses(lenses: readonly Lens[]): Lens[] {
  return lenses.filter((lens) => {
    if (lens.id === AUTO_COLOR_FROM_LIST_ID) return false;
    if (!lens.builtin) return true;
    const original = BUILTIN_LENSES.find((b) => b.id === lens.id);
    return !original || isModifiedFromBuiltin(lens, original);
  });
}

/** Encode live capturable lenses in the exact portable shape stored in a flavor. */
export function captureFlavorLenses(lenses: readonly Lens[]): Flavor['lenses'] {
  return selectCapturableLenses(lenses).map(encodeFlavorLens);
}

/** Symmetric drift between capturable live lenses and a saved profile, ignoring untouched legacy built-ins. */
export function countUncapturedLensDrift(liveSavedLenses: readonly Lens[], profileLenses: readonly Flavor['lenses'][number][]): number {
  const capturable = captureFlavorLenses(liveSavedLenses), capturableIds = new Set(capturable.map((lens) => lens.id));
  const capturedById = new Map(profileLenses.map((lens) => [lens.id, lens]));
  const allCurrentById = new Map(liveSavedLenses.filter((lens) => lens.id !== AUTO_COLOR_FROM_LIST_ID).map((lens) => [lens.id, encodeFlavorLens(lens)]));
  const missingOrEditedLive = capturable.filter((lens) => { const saved = capturedById.get(lens.id); return !saved || !sameCapturedLens(saved, lens); }).length;
  const revertedOrDeletedCaptured = profileLenses.filter((saved) => {
    if (capturableIds.has(saved.id)) return false;
    const builtin = BUILTIN_LENSES.find((b) => b.id === saved.id), decoded = builtin ? migrateSavedLens(saved.definition) : null;
    if (builtin && decoded && saved.name === builtin.name && !isModifiedFromBuiltin(decoded, builtin)) return false;
    const current = allCurrentById.get(saved.id);
    return !current || !sameCapturedLens(saved, current);
  }).length;
  return missingOrEditedLive + revertedOrDeletedCaptured;
}

export function sameCapturedLens(a: Flavor['lenses'][number], b: Flavor['lenses'][number]): boolean {
  return a.id === b.id && a.name === b.name && deepSame(a.definition, b.definition);
}

export async function captureEnabledFlavorExtensions(host: Pick<ExtensionHostService, 'listInstalled'>): Promise<Flavor['extensions']> {
  return (await host.listInstalled())
    .filter((rec) => rec.enabled)
    .map((rec) => ({ id: rec.id, version: rec.version, source: rec.source, bundleHash: rec.bundleHash, grantedCapabilities: [...rec.grantedCapabilities], enabled: true }));
}

/** The native Capture/New snapshot controls share the same live saved lens, clash and sidebar capture. */
export function captureNativeFlavor(
  target: Flavor,
  extensions?: Flavor['extensions'],
): Flavor {
  const state = useViewerStore.getState();
  return { ...target,
    ...(extensions !== undefined ? { extensions } : {}),
    lenses: captureFlavorLenses(state.savedLenses),
    settings: { ...target.settings, clash: captureClashConfig() },
    layout: { ...target.layout, state: { ...target.layout?.state, sidebar: toJsonValue(state.serializeSidebarLayout()) } },
    updatedAt: new Date().toISOString(),
  };
}
/** 8 hex chars; getRandomValues works on plain-HTTP origins, unlike randomUUID. */
function randomSuffix(): string {
  return crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8, '0');
}
export function createNativeFlavor(
  name: string,
  description: string,
  snapshot: boolean,
  extensions: Flavor['extensions'] = [],
): Flavor {
  if (!name.trim()) throw new Error('A nonempty native flavor name is required.');
  const now = new Date().toISOString();
  const stamp = now.replace(/[:.]/g, '-').toLowerCase();
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const flavor: Flavor = { schemaVersion: 1, id: `local.${slug || 'flavor'}.${stamp}.${randomSuffix()}`, name, description, createdAt: now, updatedAt: now, extensions: snapshot ? extensions : [], lenses: [], savedQueries: [], keybindings: [], layout: { state: {} }, settings: {} };
  return snapshot ? captureNativeFlavor(flavor, extensions) : flavor;
}

/** Snapshot the current clash rule-set + detection settings for a flavor's
 *  `settings.clash` blob, so each profile carries its own clash config. */
export function captureClashConfig(): FlavorJsonValue {
  const s = useViewerStore.getState();
  return toJsonValue(serializeClashConfig(s.clashPresets, { mode: s.clashMode, tolerance: s.clashTolerance, clearance: s.clashClearance, duplicateTolerance: s.clashDuplicateTolerance, clusterEpsilon: s.clashClusterEpsilon, reportTouch: s.clashReportTouch, groupBy: s.clashGroupBy }));
}
