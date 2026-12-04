/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The configuration a host hands the stock viewer at start, and the one fetch
 * that gets it when the build names a URL (`VITE_VIEWER_CONFIG_URL`).
 *
 * Loading FAILS CLOSED. A host that restricts features must never end up
 * with a viewer that shows everything because its config endpoint was down,
 * so every failure here (wrong origin, network, status, body, shape) throws a
 * `ViewerConfigError` and the entry shows an error instead of mounting.
 */

import { normalizeProcessedModelHash } from '@ifc-lite/server-client/processed-model';
import { isLoopbackHostname } from '../loopback.js';
import { yawTransform } from '../model-placement/matrix-placement.js';
import { HostViewError, parseHostSavedView, type HostSavedView } from '../host-view/host-view.js';
import type { FeatureSelection } from './index';
import type { ClashRunDelivery } from '@ifc-lite/host-protocol';
import type { HostClashRule, HostClashRules, HostClashSide } from '../clash/host-rules.js';

export interface ViewerRuntimeConfig {
  version: 1;
  /** Which features are on. Unknown ids are ignored, so old viewers and new configs mix. */
  features?: FeatureSelection;
  /** BCP 47 tag the host prefers. A language the user chose in Settings still wins. */
  locale?: string;
  /** The processing server for server-processed models: a path on this origin or an http(s) URL. Replaces `VITE_IFC_SERVER_URL`. */
  server?: { url: string };
  /**
   * What to open at start, without the IFC reaching the browser. `federation`, when present,
   * wins: `processedModel` is then only for viewers that predate federations. `view` is the
   * saved view to show once those models have loaded.
   */
  open?: {
    processedModel?: ProcessedModelStart; federation?: ProcessedFederationStart; view?: HostSavedView;
    /** Why `open.view` was set aside: a view in another shape never blocks the models; the host is told instead. */
    viewError?: string;
  };
  /** The embedding window's origin: saved views, clash runs and decisions go to it as window messages. */
  host?: ViewerHostBridgeConfig;
  /**
   * Clash rules the host defines (a coordination round's matrix): the clash panel offers them,
   * those `enabled` selected, next to the user's own presets. Each side names federation slots.
   */
  clash?: HostClashRules;
}

export interface ViewerHostBridgeConfig {
  /** Exactly the embedding page's origin (`https://…`, `http:` only for a loopback host). */
  origin: string;
  /** `'on-submit'` (default): a clash run is sent when the user submits it. `'every-run'`: every finished run. */
  clashRuns?: ClashRunDelivery;
}

/** A model the processing server already processed. */
export interface ProcessedModelStart { sha256: string; bytes: number; name: string }

/** One model of a federation: a stored result, its place in the federation, and whether it starts visible. */
export interface ProcessedFederationSlot extends ProcessedModelStart {
  /** The host's stable id for this slot; the loaded model keeps it as its id. */
  slot: string;
  /** What the model list shows; at most 120 characters. */
  label: string;
  visible: boolean;
  /**
   * Column-major 4x4 in the slot model's own IFC world frame: project coordinates in metres, Z up.
   * A heading about the vertical axis through that frame's origin, then a translation; nothing else.
   * Independent of the viewer's render origin (RTC shift), which the viewer accounts for itself.
   */
  transform?: number[];
}

/** Several processed models opened together; the first slot is the primary model. */
export interface ProcessedFederationStart {
  id: string;
  slots: ProcessedFederationSlot[];
}

/** Model ids the viewer gives a meaning of their own (the single-model store): no slot may use one. */
const RESERVED_SLOT_IDS = new Set(['default', 'legacy', '__legacy__']);

/** The most slots one federation may name. */
export const MAX_FEDERATION_SLOTS = 64;
/** The longest federation or slot id; ids are identities, not text. */
const MAX_ID_LENGTH = 128;
/** The longest slot label: a model-list row, not a document. */
const MAX_LABEL_LENGTH = 120;

/** Why a configuration could not be used. `code` is stable; `message` is for the console. */
export type ViewerConfigErrorCode = 'cross-origin' | 'unreachable' | 'status' | 'not-json' | 'invalid';

export class ViewerConfigError extends Error {
  readonly code: ViewerConfigErrorCode;
  constructor(code: ViewerConfigErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ViewerConfigError';
    this.code = code;
  }
}

/** The query parameter a host puts on the viewer URL to say what the page is for. */
export const CONTEXT_QUERY_PARAM = 'context';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(what: string): never {
  throw new ViewerConfigError('invalid', `Viewer configuration is invalid: ${what}`);
}

function stringList(value: unknown, where: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) invalid(`${where} must be a list of strings`);
  return value as string[];
}

const SAME_ORIGIN = 'https://viewer.invalid';
// The member's name only, to keep the eager bundle small; the rules are in docs/guide/viewer-deployment-config.md.
const BAD_SERVER = 'server.url';
const BAD_OPEN = 'open.processedModel';
const BAD_FEDERATION = 'open.federation';

/**
 * A same-origin path (`/…`, not `//…`) or an absolute `https:` URL; `http:` only
 * from an `http:` page or to a loopback host. Kept in normalized form. No
 * query, fragment or credentials: the client appends `/api/v1/…` to it.
 */
function parseServer(value: unknown, pageUrl: string | undefined): { url: string } {
  if (!isRecord(value) || typeof value.url !== 'string' || value.url.trim() === '') invalid(BAD_SERVER);
  const raw = value.url.trim();
  const isPath = raw.startsWith('/') && !raw.startsWith('//');
  let url: URL;
  try {
    url = new URL(raw, isPath ? SAME_ORIGIN : undefined);
  } catch {
    invalid(BAD_SERVER);
  }
  // A literal ? or # always opens a query or fragment, even an empty one that `search`/`hash` report as ''.
  if (/[?#]/.test(raw) || url.username || url.password) invalid(BAD_SERVER);
  if (isPath) {
    // `/\host` parses as another host, and dot segments can normalize to `//host`.
    if (url.origin !== SAME_ORIGIN || url.pathname.startsWith('//')) invalid(BAD_SERVER);
    return { url: url.pathname };
  }
  const httpPage = pageUrl !== undefined && new URL(pageUrl).protocol === 'http:';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && (httpPage || isLoopbackHostname(url.hostname)))) {
    invalid(BAD_SERVER);
  }
  return { url: url.href };
}

/** A stored result, its hash lowercased by the server client's rule. */
function parseProcessedModel(value: unknown, where: string): ProcessedModelStart {
  if (!isRecord(value)) invalid(where);
  const { sha256, bytes, name } = value;
  const hash = normalizeProcessedModelHash(sha256) ?? invalid(where);
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) invalid(where);
  if (typeof name !== 'string' || name.trim() === '') invalid(where);
  return { sha256: hash, bytes, name };
}

function isId(value: unknown): value is string {
  // No control characters: an id lands in logs and in model maps, never as markup.
  if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_ID_LENGTH) return false;
  for (let i = 0; i < value.length; i++) { const code = value.charCodeAt(i); if (code < 32 || code === 127) return false; }
  return true;
}

function parseFederation(value: unknown): ProcessedFederationStart {
  if (!isRecord(value) || !isId(value.id) || !Array.isArray(value.slots)) invalid(BAD_FEDERATION);
  if (value.slots.length === 0 || value.slots.length > MAX_FEDERATION_SLOTS) invalid(`${BAD_FEDERATION}.slots`);
  const seen = new Set<string>();
  const entries: unknown[] = []; // by index: holes read as undefined, and no host iterator decides what is read
  for (let i = 0; i < value.slots.length; i++) entries.push(value.slots[i]);
  const slots = entries.map((entry: unknown, index): ProcessedFederationSlot => {
    const where = `${BAD_FEDERATION}.slots[${index}]`;
    if (!isRecord(entry) || !isId(entry.slot) || seen.has(entry.slot)) invalid(where);
    // These ids name the single-model store, not a model: a slot under one would resolve as unfederated ids.
    if (RESERVED_SLOT_IDS.has(entry.slot)) invalid(`${where}.slot: ${JSON.stringify(entry.slot)} is reserved`);
    if (typeof entry.label !== 'string' || entry.label.trim() === '' || entry.label.length > MAX_LABEL_LENGTH || typeof entry.visible !== 'boolean') invalid(where);
    seen.add(entry.slot);
    const slot: ProcessedFederationSlot = { slot: entry.slot, label: entry.label, ...parseProcessedModel(entry, where), visible: entry.visible };
    if (entry.transform !== undefined) {
      if (!yawTransform(entry.transform)) invalid(`${where}.transform`);
      slot.transform = [...(entry.transform as number[])];
    }
    return slot;
  });
  return { id: value.id, slots };
}

/** Lenient, unlike the rest: a view this viewer cannot read is set aside with its reason, and the models still open. */
function parseView(value: unknown): { view: HostSavedView } | { viewError: string } {
  try {
    return { view: parseHostSavedView(value) };
  } catch (error) {
    if (error instanceof HostViewError) return { viewError: error.message };
    throw error;
  }
}

/** The start model or federation. A present member is checked even when another wins: a malformed one is a host bug either way. */
function parseOpen(value: unknown): NonNullable<ViewerRuntimeConfig['open']> {
  if (!isRecord(value) || (value.processedModel === undefined && value.federation === undefined)) invalid(BAD_OPEN);
  const processedModel = value.processedModel === undefined ? undefined : parseProcessedModel(value.processedModel, BAD_OPEN);
  const view = value.view === undefined ? undefined : parseView(value.view);
  if (value.federation !== undefined) return { federation: parseFederation(value.federation), ...view };
  return { processedModel: processedModel ?? invalid(BAD_OPEN), ...view };
}

/** An exact origin: what `postMessage` targets and what an incoming message's `origin` is compared with. */
function parseHost(value: unknown): ViewerHostBridgeConfig {
  if (!isRecord(value) || typeof value.origin !== 'string') invalid('host.origin');
  let url: URL;
  try { url = new URL(value.origin); } catch { invalid('host.origin'); }
  if (url.origin !== value.origin || !(url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHostname(url.hostname)))) invalid('host.origin');
  if (value.clashRuns !== undefined && value.clashRuns !== 'every-run' && value.clashRuns !== 'on-submit') invalid('host.clashRuns');
  return { origin: url.origin, ...(value.clashRuns !== undefined ? { clashRuns: value.clashRuns } : {}) };
}

/** The most rules `clash` may hold. */
export const MAX_HOST_CLASH_RULES = 500;
const BAD_CLASH = 'clash';
const SEVERITIES = new Set(['critical', 'major', 'minor', 'info']);
const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= max;
const isLength = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;

/**
 * One `|` alternative of an IFC type selector as `matchesSelector` (packages/clash/src/selectors.ts) reads it:
 * `*`, or a type name with an optional leading `!` and trailing `*`. Keep in step with that grammar.
 * `!*` is left out: it excludes every type.
 */
const SELECTOR_ALTERNATIVE = /^(?:\*|!?[A-Za-z][A-Za-z0-9_]*\*?)$/;
/**
 * Refuses malformed syntax, which would match nothing and leave the rule running empty without an error.
 * Empty alternatives are skipped, as the engine skips them.
 */
const isSelector = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length > 200) return false;
  const alternatives = value.split('|').map((alternative) => alternative.trim()).filter(Boolean);
  return alternatives.length > 0 && alternatives.every((alternative) => SELECTOR_ALTERNATIVE.test(alternative));
};

function parseClashSide(value: unknown, where: string): HostClashSide {
  if (!isRecord(value) || !Array.isArray(value.slots) || value.slots.length > MAX_FEDERATION_SLOTS) invalid(where);
  if (!isSelector(value.selector)) invalid(`${where}.selector`);
  // By index, so a hole in a sparse array is refused rather than skipped.
  const slots: string[] = [];
  for (let i = 0; i < value.slots.length; i++) {
    const slot: unknown = value.slots[i];
    if (!isId(slot)) invalid(`${where}.slots[${i}]`);
    if (!slots.includes(slot)) slots.push(slot);
  }
  return { slots: slots.sort(), selector: value.selector };
}

/** Checked like the rest: rules the viewer cannot read would run as something else, so they refuse the configuration. */
function parseClash(value: unknown): HostClashRules {
  if (!isRecord(value) || !isText(value.name, MAX_LABEL_LENGTH) || !Array.isArray(value.rules) || value.rules.length > MAX_HOST_CLASH_RULES) invalid(BAD_CLASH);
  const seen = new Set<string>();
  const entries: unknown[] = [];
  for (let i = 0; i < value.rules.length; i++) entries.push(value.rules[i]);
  const rules = entries.map((rule, index): HostClashRule => {
    const where = `${BAD_CLASH}.rules[${index}]`;
    if (!isRecord(rule) || !isId(rule.id) || seen.has(rule.id) || !isText(rule.name, MAX_LABEL_LENGTH)) invalid(where);
    seen.add(rule.id);
    if (rule.mode !== 'hard' && rule.mode !== 'clearance') invalid(`${where}.mode`);
    if (!isLength(rule.tolerance, 1)) invalid(`${where}.tolerance`);
    // A clearance rule needs its gap and a hard rule has none, as the engine reads them.
    if (rule.mode === 'clearance' ? !(isLength(rule.clearance, 10) && rule.clearance > 0) : rule.clearance !== null) invalid(`${where}.clearance`);
    if (typeof rule.severity !== 'string' || !SEVERITIES.has(rule.severity)) invalid(`${where}.severity`);
    if (typeof rule.reportTouch !== 'boolean' || typeof rule.enabled !== 'boolean') invalid(where);
    return {
      id: rule.id,
      name: rule.name,
      a: parseClashSide(rule.a, `${where}.a`),
      b: rule.b === null ? null : parseClashSide(rule.b, `${where}.b`),
      mode: rule.mode,
      tolerance: rule.tolerance,
      clearance: rule.clearance as number | null,
      reportTouch: rule.reportTouch,
      severity: rule.severity as HostClashRule['severity'],
      enabled: rule.enabled,
    };
  });
  return { name: value.name, rules };
}

function parseFeatures(value: unknown): FeatureSelection {
  if (!isRecord(value)) invalid('features must be an object');
  if (value.default !== 'all' && value.default !== 'none') invalid("features.default must be 'all' or 'none'");
  return {
    default: value.default,
    enable: stringList(value.enable, 'features.enable'),
    disable: stringList(value.disable, 'features.disable'),
  };
}

/**
 * Check an untrusted value against the version 1 shape. Members this viewer
 * does not know are dropped, not refused: a newer host may send more.
 */
export function parseViewerRuntimeConfig(
  value: unknown,
  /** The page the viewer runs on; decides whether an `http:` server URL is allowed. */
  pageUrl: string | undefined = typeof location === 'undefined' ? undefined : location.href,
): ViewerRuntimeConfig {
  if (!isRecord(value)) invalid('expected a JSON object');
  if (value.version !== 1) invalid(`unsupported version ${JSON.stringify(value.version)}; this viewer reads version 1`);
  const config: ViewerRuntimeConfig = { version: 1 };
  if (value.features !== undefined) config.features = parseFeatures(value.features);
  if (value.locale !== undefined) {
    if (typeof value.locale !== 'string' || value.locale.trim() === '') invalid('locale must be a non-empty string');
    config.locale = value.locale;
  }
  if (value.server !== undefined) config.server = parseServer(value.server, pageUrl);
  if (value.open !== undefined) config.open = parseOpen(value.open);
  if (value.host !== undefined) config.host = parseHost(value.host);
  if (value.clash !== undefined) config.clash = parseClash(value.clash);
  return config;
}

export interface ViewerConfigRequest {
  /** `VITE_VIEWER_CONFIG_URL`: a path or URL on the page's own origin. */
  url: string;
  /** The page's `location.href`: the base for a relative `url` and the source of `?context=`. */
  pageUrl: string;
  fetch: typeof fetch;
  /** How long the whole request may take, body included, before it counts as unreachable. */
  timeoutMs?: number;
}

/**
 * A request that never answers must end in the error screen, and before the
 * boot watchdog's 30 s backstop in `index.html`: `#root` is empty while the
 * configuration loads, so a later end would let the watchdog reload a page
 * whose only problem is a slow endpoint.
 */
const CONFIG_TIMEOUT_MS = 15_000;

/**
 * Fetch and check the host's configuration. Same-origin only, like the
 * `?model=` autoload: the request carries the user's cookies, and the answer
 * decides what the viewer shows, so neither may involve another origin.
 */
export async function loadViewerRuntimeConfig(request: ViewerConfigRequest): Promise<ViewerRuntimeConfig> {
  const page = new URL(request.pageUrl);
  let target: URL;
  try {
    target = new URL(request.url, page);
  } catch (error) {
    throw new ViewerConfigError('invalid', 'The viewer configuration URL is malformed', { cause: error });
  }
  if (target.origin !== page.origin) {
    throw new ViewerConfigError('cross-origin', `The viewer configuration must come from ${page.origin}, not ${target.origin}`);
  }
  const context = page.searchParams.get(CONTEXT_QUERY_PARAM);
  if (context !== null) target.searchParams.set(CONTEXT_QUERY_PARAM, context);

  // A plain timer, not `AbortSignal.timeout`: that one's timer does not keep a
  // Node process alive, so a test of the timeout would end before it fires.
  const timeout = new AbortController();
  const signal = timeout.signal;
  const timer = setTimeout(() => timeout.abort(new DOMException('The viewer configuration timed out', 'TimeoutError')), request.timeoutMs ?? CONFIG_TIMEOUT_MS);
  try {
    return await fetchConfig(target, page, request.fetch, signal);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchConfig(target: URL, page: URL, fetchImpl: typeof fetch, signal: AbortSignal): Promise<ViewerRuntimeConfig> {
  let response: Response;
  try {
    response = await fetchImpl(target.href, {
      // The platform refuses a redirect to another origin before requesting it.
      mode: 'same-origin',
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      headers: { Accept: 'application/json' },
    });
  } catch (error) {
    throw new ViewerConfigError('unreachable', 'The viewer configuration could not be fetched (network failure, or a redirect to another origin)', { cause: error });
  }
  // A caller's own fetch (a wrapper, a polyfill) may ignore `mode`; the answer must still be ours.
  if (response.url && new URL(response.url, page).origin !== page.origin) {
    throw new ViewerConfigError('cross-origin', `The viewer configuration was redirected away from ${page.origin}`);
  }
  if (!response.ok) {
    throw new ViewerConfigError('status', `The viewer configuration request answered ${response.status}`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    // The timeout also covers the body; a body that stops arriving is unreachable, not malformed.
    if (signal.aborted) throw new ViewerConfigError('unreachable', 'The viewer configuration did not arrive in time', { cause: error });
    throw new ViewerConfigError('not-json', 'The viewer configuration is not JSON', { cause: error });
  }
  return parseViewerRuntimeConfig(body, page.href);
}
