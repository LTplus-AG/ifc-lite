/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { UploadTarget, UploadOptions, UploadResult, DownloadOptions } from './file-transfer-types.js';
export type { UploadTarget, UploadOptions, UploadResult, UploadConflict, DownloadOptions } from './file-transfer-types.js';

import type { SourceAuth } from './source-auth.js';
export type { SourceAuth, SourceIdentity } from './source-auth.js';

import type { PluginManifest } from './manifest-types.js';
export type {
  PluginManifest,
  PluginAuthKind,
  PluginPermissions,
  RelayDeclaration,
  PluginContributions,
  ProviderCapabilities,
  WriteBackMode,
  PluginPreferenceType,
  PluginPreference,
  DropdownOption,
} from './manifest-types.js';

import type {
  PluginContext,
  Page,
  ListOptions,
  SourceProject,
  SourceContainer,
  SourceFile,
  SourceRevision,
  RevisionWatchResult,
  SourceFileRef,
  FileFilter,
} from './source-model-types.js';
export type {
  PluginContext,
  PublicFetchInit,
  KeyValueStore,
  Logger,
  Page,
  ListOptions,
  SourceProject,
  SourceContainer,
  SourceFile,
  SourceRevision,
  RevisionEvent,
  RevisionWatchResult,
  SourceFileRef,
  FileFilter,
} from './source-model-types.js';

// ============================================================================
// File-source plugin API — the stable contract between host and provider.
//
// This package is dependency-free. Plugins import only from here; they never
// touch the DOM, the store, or any app-internal module.
//
// Providers differ in auth, CORS, filtering and download transport. Declare
// those differences as capabilities rather than assuming one provider's API.
// ============================================================================

// ---------------------------------------------------------------------------
// FileSourceProvider — the core interface plugins implement
// ---------------------------------------------------------------------------

export interface FileSourceProvider {
  readonly manifest: PluginManifest;

  /** Required when `manifest.auth === 'interactive'`. */
  readonly auth?: SourceAuth;

  /**
   * List projects visible to the authenticated identity.
   *
   * Providers reporting `projectsAreDiscoverableOnly` may return a partial or
   * empty page when `query` is absent; the host then prompts the user to
   * search or paste a URL rather than presenting the result as complete.
   */
  listProjects(ctx: PluginContext, options?: ListProjectsOptions): Promise<Page<SourceProject>>;

  /**
   * List containers within a project. `parentId` omitted means top level.
   *
   * The shape of the result is governed by `capabilities.containerListing`:
   * `direct-children` returns only immediate children, `flat-subtree` returns
   * the whole descendant set flattened with `parentId` links intact.
   */
  listContainers(
    ctx: PluginContext,
    projectId: string,
    parentId?: string,
    options?: ListOptions,
  ): Promise<Page<SourceContainer>>;

  /** List container files; descendants follow `capabilities.listFilesIsRecursive`. */
  listFiles(
    ctx: PluginContext,
    projectId: string,
    containerId: string,
    filter?: FileFilter,
    options?: ListOptions,
  ): Promise<Page<SourceFile>>;

  /** Download file content. */
  download(ctx: PluginContext, ref: SourceFileRef, options?: DownloadOptions): Promise<ArrayBuffer>;

  /** Write bytes when `capabilities.writeBack` is non-empty. `new-version` appends
   * a revision, the other modes create a file. Conflicts resolve without writing,
   * and unexpected failures reject. */
  uploadFile?(
    ctx: PluginContext,
    target: UploadTarget,
    bytes: ArrayBuffer,
    options?: UploadOptions,
  ): Promise<UploadResult>;

  /** Optional synchronous destination check for creating files in an existing container. */
  canCreateFileIn?(containerId: string): boolean;

  /** Optional: revision history for one file, newest first. */
  listRevisions?(
    ctx: PluginContext,
    ref: SourceFileRef,
    options?: ListOptions,
  ): Promise<Page<SourceRevision>>;

  /**
   * Optional: detect new revisions.
   *
   * Providers with a delta or change-feed endpoint should use `cursor` and
   * ignore `refs`, returning a fresh cursor each call. Providers without one
   * poll the given `refs`. Either way the host passes both, and the cost of
   * the call is the provider's business rather than the host's guess.
   */
  watchRevisions?(
    ctx: PluginContext,
    refs: readonly SourceFileRef[],
    cursor?: string,
    options?: ListOptions,
  ): Promise<RevisionWatchResult>;

  /** Optional: server-side file search within a project. */
  searchFiles?(
    ctx: PluginContext,
    projectId: string,
    query: string,
    filter?: FileFilter,
    options?: ListOptions,
  ): Promise<Page<SourceFile>>;

  /** Optional: test the connection and return a diagnostic message. */
  testConnection?(ctx: PluginContext): Promise<ConnectionTestResult>;
}

export interface ListProjectsOptions extends ListOptions {
  /** Free-text query, for providers that can only discover projects by search. */
  readonly query?: string;
}

export interface ConnectionTestResult {
  readonly ok: boolean;
  readonly message: string;
  /** Number of accessible projects, when the provider can count them cheaply. */
  readonly projectCount?: number;
}

// ---------------------------------------------------------------------------
// Source tag — metadata attached to federated models loaded from a provider
// ---------------------------------------------------------------------------

export interface SourceTag {
  readonly provider: string;
  readonly projectId: string;
  readonly containerId: string;
  readonly fileId: string;
  readonly revisionId: string;
  readonly loadedAt: number;
}
