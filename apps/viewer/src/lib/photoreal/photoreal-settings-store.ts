/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Persisted Render settings (#12386): an external store the Render panel
 * reads with `useSyncExternalStore` and the running session follows.
 *
 * Settings use the set of loaded source fingerprints or processed model hashes as their project
 * identity. Grading and render options live in localStorage, with one
 * matching HDRI in IndexedDB. Until every source is identified, edits stay
 * in memory. Blocked storage leaves the current project usable.
 */

import {
  DEFAULT_PHOTOREAL_SETTINGS, normalizePhotorealSettings, type PhotorealSettings,
} from './photoreal-settings.js';

const STORAGE_PREFIX = 'ifc-lite:photoreal:project:';
const HDRI_DB = 'ifc-lite-photoreal';
const HDRI_STORE = 'environment';
/** Radiance files above this are refused: they cost seconds to parse and hundreds of MB of GPU memory. */
export const PHOTOREAL_MAX_HDRI_BYTES = 64 * 1024 * 1024;

export interface PhotorealHdri {
  name: string;
  bytes: ArrayBuffer;
}

let projectKey: string | null = null;
let projectModels: Array<{ slot: string; fingerprint?: string }> = [];
let transientEdits: Partial<PhotorealSettings> = {};
let transientHdriChanged = false;
let hdriRevision = 0;
let settings: PhotorealSettings = normalizePhotorealSettings({});
let hdri: PhotorealHdri | null = null;
let hdriRestore: Promise<PhotorealHdri | null> | null = null;
const listeners = new Set<() => void>();

function load(key: string | null): PhotorealSettings {
  try {
    const raw = key === null ? null : globalThis.localStorage?.getItem(key);
    return normalizePhotorealSettings(raw ? JSON.parse(raw) : {});
  } catch {
    return normalizePhotorealSettings({});
  }
}

function persist(): void {
  if (projectKey === null) return;
  try { globalThis.localStorage?.setItem(projectKey, JSON.stringify(settings)); } catch { /* swallow-ok: settings remain available in memory when localStorage is blocked */ }
}

function notify(): void {
  for (const listener of listeners) listener();
}

interface RenderProjectModel {
  id?: string;
  sourceFingerprint?: string;
  processedModel?: { sha256: string };
}

export function setPhotorealProject(models: Iterable<RenderProjectModel>): void {
  const entries = Array.from(models);
  const fingerprints = entries.map(model => model.sourceFingerprint
    || (model.processedModel?.sha256 ? `processed:${model.processedModel.sha256}` : undefined));
  const identifiable = fingerprints.length > 0 && fingerprints.every((value): value is string => !!value);
  const next = identifiable ? STORAGE_PREFIX + JSON.stringify([...new Set(fingerprints)].sort()) : null;
  const identifiedModels = entries.map((model, index) => {
    const fingerprint = fingerprints[index];
    const slot = model.id === undefined ? `source:${fingerprint ?? ''}` : `model:${model.id}`;
    return { slot, fingerprint };
  }).sort((left, right) => left.slot.localeCompare(right.slot));
  // A newly discovered fingerprint belongs to the same slot. A changed or
  // lost fingerprint for a previously identified slot means a different set.
  const sameModels = identifiedModels.length === projectModels.length && identifiedModels.every(({ slot, fingerprint }, index) => {
    const previous = projectModels[index];
    return previous.slot === slot && (previous.fingerprint === undefined || previous.fingerprint === fingerprint);
  });
  projectModels = identifiedModels;
  if (next === projectKey && (next !== null || sameModels)) return;
  const identifiedInPlace = projectKey === null && next !== null && sameModels;
  projectKey = next;
  const saved = load(next);
  if (identifiedInPlace) {
    settings = normalizePhotorealSettings({ ...saved, ...transientEdits });
    if (Object.keys(transientEdits).length > 0) persist();
    if (transientHdriChanged) void persistHdri(next, hdri);
    else hdriRestore = null;
  } else {
    hdriRevision++;
    settings = saved;
    hdri = null;
    hdriRestore = null;
  }
  transientEdits = {};
  transientHdriChanged = false;
  if (settings.environment === 'hdri') void loadPhotorealHdri();
  notify();
}

export function subscribePhotorealSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Snapshot for `useSyncExternalStore`: the same object until something changes. */
export function getPhotorealSettings(): PhotorealSettings {
  return settings;
}

export function updatePhotorealSettings(patch: Partial<PhotorealSettings>): void {
  const next = normalizePhotorealSettings({ ...settings, ...patch });
  // An upload still reading its file must respect a newer environment choice.
  if (next.environment !== settings.environment) hdriRevision++;
  if (projectKey === null) {
    const entries = (Object.keys(patch) as (keyof PhotorealSettings)[]).map((key) => [key, next[key]]);
    transientEdits = { ...transientEdits, ...Object.fromEntries(entries) };
  }
  if ((Object.keys(next) as (keyof PhotorealSettings)[]).every((key) => next[key] === settings[key])) return;
  settings = next;
  if (settings.environment === 'hdri') void loadPhotorealHdri();
  persist();
  notify();
}

export function resetPhotorealSettings(): void {
  hdriRevision++;
  updatePhotorealSettings({ ...DEFAULT_PHOTOREAL_SETTINGS });
}

/** The HDRI already in memory (see {@link loadPhotorealHdri} to restore it). */
export function getPhotorealHdri(): PhotorealHdri | null {
  return hdri;
}

/** Name of the stored HDRI for the panel, or null. Snapshot for `useSyncExternalStore`. */
export function getPhotorealHdriName(): string | null {
  return hdri?.name ?? null;
}

function openHdriDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const request = globalThis.indexedDB?.open(HDRI_DB, 1);
      if (!request) { resolve(null); return; }
      let blocked = false;
      request.onupgradeneeded = () => { request.result.createObjectStore(HDRI_STORE); };
      request.onsuccess = () => blocked ? request.result.close() : resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => { blocked = true; resolve(null); };
    } catch {
      resolve(null);
    }
  });
}

async function withHdriStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const db = await openHdriDb();
  if (!db) return null;
  try {
    return await new Promise<T | null>((resolve) => {
      const tx = db.transaction(HDRI_STORE, mode);
      const request = run(tx.objectStore(HDRI_STORE));
      tx.oncomplete = () => resolve(request.result ?? null);
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db.close();
  }
}

function persistHdri(key: string, value: PhotorealHdri | null): Promise<unknown> {
  return value
    ? withHdriStore('readwrite', (store) => store.put(value, key))
    : withHdriStore('readwrite', (store) => store.delete(key));
}

/** The HDRI to light with: in memory, else restored once from IndexedDB. */
export function loadPhotorealHdri(): Promise<PhotorealHdri | null> {
  if (hdri) return Promise.resolve(hdri);
  if (hdriRestore) return hdriRestore;
  const key = projectKey;
  if (key === null) return Promise.resolve(null);
  const restore = withHdriStore<PhotorealHdri>('readonly', (store) => store.get(key)).then((stored) => {
    const valid = stored && typeof stored.name === 'string' && stored.bytes instanceof ArrayBuffer ? stored : null;
    if (hdriRestore !== restore) return null;
    if (valid) { hdri = valid; notify(); }
    return valid;
  });
  hdriRestore = restore;
  return restore;
}

export type PhotorealHdriRefusal = 'too-large' | 'not-radiance' | 'superseded';

/** Quick format gate: Radiance files start with `#?RADIANCE` or `#?RGBE`. */
export function isRadianceHeader(bytes: ArrayBuffer): boolean {
  const head = new TextDecoder('ascii').decode(new Uint8Array(bytes, 0, Math.min(16, bytes.byteLength)));
  return head.startsWith('#?RADIANCE') || head.startsWith('#?RGBE');
}

/** Store a user HDRI and switch the environment to it. Resolves with a refusal reason, or null on success. */
export async function setPhotorealHdri(name: string, file: Blob | ArrayBuffer): Promise<PhotorealHdriRefusal | null> {
  const size = file instanceof ArrayBuffer ? file.byteLength : file.size;
  if (size > PHOTOREAL_MAX_HDRI_BYTES) return 'too-large';
  const revision = ++hdriRevision;
  const bytes = file instanceof ArrayBuffer ? file : await file.arrayBuffer();
  if (revision !== hdriRevision) return 'superseded';
  if (!isRadianceHeader(bytes)) return 'not-radiance';
  hdri = { name, bytes };
  hdriRestore = Promise.resolve(hdri);
  const key = projectKey;
  if (key === null) transientHdriChanged = true;
  const persisted = key === null ? null : persistHdri(key, hdri);
  if (settings.environment === 'hdri') notify();
  else updatePhotorealSettings({ environment: 'hdri' });
  await persisted;
  return null;
}

export async function clearPhotorealHdri(): Promise<void> {
  const key = projectKey;
  hdriRevision++;
  hdri = null;
  hdriRestore = Promise.resolve(null);
  if (key === null) transientHdriChanged = true;
  const persisted = key === null ? null : persistHdri(key, null);
  if (settings.environment === 'sky') {
    if (key === null) transientEdits.environment = 'sky';
    notify();
  }
  else updatePhotorealSettings({ environment: 'sky' });
  await persisted;
}

/** Test hook: forget the in-memory project and subscribers. */
export function __resetPhotorealSettingsStoreForTests(): void {
  projectKey = null;
  projectModels = [];
  transientEdits = {};
  transientHdriChanged = false;
  hdriRevision++;
  settings = load(null);
  hdri = null;
  hdriRestore = null;
  listeners.clear();
}
