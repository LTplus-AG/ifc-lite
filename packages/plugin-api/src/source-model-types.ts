/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// ---------------------------------------------------------------------------
// Plugin context — injected by the host at runtime
// ---------------------------------------------------------------------------

export interface PluginContext {
  /**
   * Host-injected fetch for *authenticated* API calls. The host enforces
   * `permissions.network` against the upstream hostname, applies the declared
   * relay if any, never follows redirects (a redirect off the checked host
   * would leak request headers), never attaches ambient credentials
   * (`credentials: 'omit'` — a relay makes requests same-origin, so the
   * default would send the app's own cookies upstream), and retries `429` and
   * `503` responses carrying `Retry-After` with bounded backoff.
   *
   * Providers must use this instead of global `fetch`.
   */
  readonly fetch: typeof fetch;
  /**
   * Fetch for pre-signed, credential-free URLs — the download links some
   * providers return, which point at a CDN or tenant host and are invalidated
   * by sending an `Authorization` header at all.
   *
   * Enforced against `permissions.publicNetwork`. The host strips every
   * request header except `Accept` and `Range`, so a provider cannot use this
   * path to smuggle a credential to a host outside `permissions.network`.
   * Redirects are followed, since pre-signed URLs commonly bounce.
   */
  readonly fetchPublic: (url: string, init?: PublicFetchInit) => Promise<Response>;
  /** Retrieve a preference value (secret or plain). */
  getPreference(name: string): Promise<string | undefined>;
  /** Namespaced key-value store (localStorage-backed in the reference host; treat values as user-revocable, not securely encrypted). */
  readonly storage: KeyValueStore;
  readonly log: Logger;
}

export interface PublicFetchInit {
  readonly signal?: AbortSignal;
  /** Byte range for resumable or chunked downloads, e.g. `"bytes=0-1048575"`. */
  readonly range?: string;
}

export interface KeyValueStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export interface Logger {
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

// ---------------------------------------------------------------------------
// Paging
// ---------------------------------------------------------------------------

/**
 * One page of results. `cursor` is an opaque provider-defined continuation
 * token; `undefined` means this is the last page. Hosts must treat it as
 * opaque and must not persist it across sessions.
 */
export interface Page<T> {
  readonly items: readonly T[];
  readonly cursor?: string;
}

/** Options accepted by every listing call. */
export interface ListOptions {
  readonly cursor?: string;
  /** Hint only; providers clamp to whatever their API allows. */
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

// ---------------------------------------------------------------------------
// Domain model — projects, containers, files, revisions
// ---------------------------------------------------------------------------

export interface SourceProject {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  /** Provider-specific metadata the host passes through opaquely. */
  readonly meta?: Record<string, unknown>;
}

export interface SourceContainer {
  readonly id: string;
  readonly name: string;
  /** Parent container id, or `undefined` for root-level containers. */
  readonly parentId?: string;
  /** `false` when the provider knows there are no child containers, so the host renders a leaf; `undefined` is unknown. */
  readonly hasChildren?: boolean;
  /** `false` when `uploadFile` cannot create a file directly here (a Dalux file area root); hosts must not offer it. */
  readonly acceptsUploads?: boolean;
  readonly meta?: Record<string, unknown>;
}

export interface SourceFile {
  /** Native resource kind, when the resource is not an ordinary file. */
  readonly kind?: 'file' | 'exchange' | 'proposal';
  /** Filename of the import artifact, distinct from the displayed resource name. */
  readonly artifactName?: string;
  /** A visible reason why this resource cannot currently be loaded. */
  readonly unavailableReason?: string;
  readonly id: string;
  readonly name: string;
  /** The container this file actually lives in, not necessarily the one queried. */
  readonly containerId: string;
  readonly mimeType?: string;
  readonly sizeBytes?: number;
  /**
   * Opaque id of the current revision. Providers whose API exposes no revision
   * identity should report a content hash or etag here; it must change when
   * the bytes change and must not change when only metadata changes.
   */
  readonly currentRevisionId: string;
  readonly modifiedAt?: string;
  readonly modifiedBy?: string;
  readonly meta?: Record<string, unknown>;
}

export interface SourceRevision {
  /**
   * Opaque revision id. Deliberately a string: SharePoint version labels are
   * `"1.0"` and `"2.0"`, not integers.
   */
  readonly id: string;
  /** Display label, provider-formatted. */
  readonly label: string;
  readonly createdAt: string;
  readonly createdBy?: string;
  readonly sizeBytes?: number;
}

export interface RevisionEvent {
  readonly fileId: string;
  readonly latestRevisionId: string;
  readonly previousRevisionId?: string;
  /** The file is gone upstream (deleted, or moved out of the user's reach). */
  readonly deleted?: boolean;
}

export interface RevisionWatchResult {
  readonly events: readonly RevisionEvent[];
  /**
   * Cursor to pass to the next `watchRevisions` call. Providers with a delta
   * endpoint return a real token here, turning polling from "re-sweep
   * everything" into a single cheap request.
   */
  readonly cursor?: string;
}

// ---------------------------------------------------------------------------
// Addressing
// ---------------------------------------------------------------------------

/**
 * Fully-qualified reference to a file. v1 passed a bare `fileId`, which forced
 * providers to keep their own id-to-location map in host storage and to crawl
 * the entire account whenever that map missed. Carrying the full path removes
 * the failure mode instead of caching around it.
 */
export interface SourceFileRef {
  readonly projectId: string;
  readonly containerId: string;
  readonly fileId: string;
  /** Omit for "latest". */
  readonly revisionId?: string;
}

// ---------------------------------------------------------------------------
// File filter
// ---------------------------------------------------------------------------

export interface FileFilter {
  /** Glob patterns matched case-insensitively against the file name. */
  readonly namePatterns?: readonly string[];
  /** MIME types to include. Advisory: many stores report IFC as octet-stream. */
  readonly mimeTypes?: readonly string[];
}
