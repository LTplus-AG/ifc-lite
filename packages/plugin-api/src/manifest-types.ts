/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// ---------------------------------------------------------------------------
// Plugin manifest
// ---------------------------------------------------------------------------

export interface PluginManifest {
  /** Kebab-case slug, unique across all providers. */
  readonly name: string;
  /** Human-readable display title. */
  readonly title: string;
  /** Optional icon shown by the host when listing providers. */
  readonly iconUrl?: string;
  /**
   * Semver caret range the host must satisfy, e.g. `"^2.0.0"`. Compared
   * against the host's implemented contract version, which the reference host
   * pins to this package's own version.
   */
  readonly api: string;
  /** Allowed outbound network access. The host's fetch wrapper enforces this. */
  readonly permissions: PluginPermissions;
  /** How the user authenticates. Drives which settings UI the host renders. */
  readonly auth: PluginAuthKind;
  /** Declarative preferences — the host auto-generates the settings UI. */
  readonly preferences: readonly PluginPreference[];
  /** What this provider can and cannot do. The host adapts its UI to these. */
  readonly capabilities: ProviderCapabilities;
  /** Contribution points. */
  readonly contributes: PluginContributions;
}

/**
 * `preferences` — the user pastes a long-lived credential (API key) into the
 * host-rendered settings form; the provider reads it via `ctx.getPreference`.
 *
 * `interactive` — the provider owns an interactive sign-in (OAuth and friends)
 * and must implement `SourceAuth`. The host renders sign-in/sign-out and an
 * identity line instead of, or alongside, the preferences form.
 */
export type PluginAuthKind = 'preferences' | 'interactive';

export interface PluginPermissions {
  /**
   * Hostnames the provider may contact. `*.example.com` matches any subdomain
   * and the apex. Enforced on the *upstream* host, before any relay rewrite.
   *
   * Wildcards exist for providers whose data host is tenant-specific and
   * therefore unknowable at build time (e.g. `*.sharepoint.com`).
   */
  readonly network: readonly string[];
  /**
   * Hostnames whose content may be fetched with `ctx.fetchPublic` — that is,
   * pre-signed URLs that must be requested *without* credentials. Kept
   * separate from `network` so a provider cannot accidentally widen the set of
   * hosts its authenticated requests can reach.
   */
  readonly publicNetwork?: readonly string[];
  /**
   * Declares that this provider's API sends no CORS headers and must be
   * reached through a same-origin path the app's own server forwards
   * upstream. The host validates the declaration against the relay routes it
   * actually has configured and refuses to register the provider otherwise,
   * so a relay can never be silently missing in production.
   */
  readonly relay?: RelayDeclaration;
}

export interface RelayDeclaration {
  /** Upstream origin + base path, e.g. `https://api.example.com/service/api`. */
  readonly upstream: string;
  /** Same-origin path the host forwards from, e.g. `/api/example`. */
  readonly path: string;
}

export interface PluginContributions {
  /** Relative paths to the provider entry modules. */
  readonly fileSources: readonly string[];
}

// ---------------------------------------------------------------------------
// Capabilities — how the host should drive this provider
// ---------------------------------------------------------------------------

export interface ProviderCapabilities {
  /** Filename filters the host should use. An empty array lists all resource
   * kinds; generated proposals/exchanges need not have a file extension. */
  readonly sourceNamePatterns?: readonly string[];
  /**
   * `direct-children` — `listContainers` returns only the direct children of
   * `parentId`. The host browses one level at a time. Correct for any API with
   * a real per-folder endpoint, and mandatory for stores large enough that
   * enumerating a whole tree is not viable.
   *
   * `flat-subtree` — `listContainers` returns every descendant of `parentId`
   * in one call, flattened, with `parentId` links intact. For APIs that cannot
   * filter by folder server-side and would otherwise need one full sweep per
   * level. The host nests the result client-side.
   */
  readonly containerListing: 'direct-children' | 'flat-subtree';
  /**
   * Whether `listFiles` on a container also returns files in its descendant
   * containers. Providers that can only sweep a whole file area report `true`;
   * the host then avoids re-querying per folder.
   */
  readonly listFilesIsRecursive: boolean;
  /** Provider implements `listRevisions`. */
  readonly revisionHistory: boolean;
  /**
   * Whether `download` can honour a `revisionId` other than the file's current
   * one. Being able to *list* history does not imply being able to *fetch* it:
   * Microsoft Graph serves historical versions only through a redirect that a
   * browser cannot follow while authenticating, so a browser-only provider can
   * offer full history in the UI and still be unable to retrieve those bytes.
   * Hosts must not offer "load this older revision" when this is false.
   */
  readonly downloadHistoricalRevisions: boolean;
  /** Provider implements `watchRevisions` for change detection. */
  readonly changeDetection: boolean;
  /** Provider implements `searchFiles`; the host shows a search box. */
  readonly search: boolean;
  /**
   * Projects cannot be enumerated — delegated Microsoft Graph, for one, has no
   * "list every site I can see". The host must offer search and/or a
   * paste-a-URL affordance instead of presenting a list as complete.
   */
  readonly projectsAreDiscoverableOnly?: boolean;
  /**
   * Whether the host should eagerly drain every page of a container's file
   * listing up front, rather than loading one page at a time with an
   * explicit "load more" (the same incremental pattern already used for
   * folders — see `containerListing`).
   *
   * Defaults to `false` (off) when omitted, so a provider that does not set
   * this gets ordinary incremental file paging. Set `true` only when the
   * provider's own UI has no per-folder "load more files" concept — Dalux is
   * the reference case: its UI always shows a folder's files as one complete
   * set, with no paginated affordance to partially match, so partial paging
   * in the host would be inventing UX the provider itself doesn't have.
   *
   * A provider with a genuine per-folder file endpoint (the expected case for
   * anything landing after Dalux — Graph-backed stores included) should leave
   * this off: incremental paging avoids blocking a folder's first render on a
   * full drain, and avoids the sweep's bounded-but-real cap on very large
   * folders (`MAX_FILE_SWEEP_ITEMS` / `MAX_FILE_SWEEP_PAGES` in
   * `apps/viewer/src/components/sources/sourceCatalogPaging.ts`).
   */
  readonly eagerFileSweep?: boolean;
  /**
   * The write-back modes `uploadFile` supports. Omit (or leave empty) for a
   * read-only provider; the host then hides every "save back to the source"
   * affordance. A provider lists only modes its API genuinely supports, and
   * `uploadFile` must reject a target whose `mode` is not listed.
   *
   * - `new-version`: a new revision of an existing file.
   * - `new-file`: a new file, named by the caller, in the container the caller
   *   chooses (typically the original file's own).
   * - `new-location`: a new file in a different container than the original.
   *   Separate from `new-file` because some stores cannot create into
   *   arbitrary folders (Dalux refuses published and shared file areas).
   */
  readonly writeBack?: readonly WriteBackMode[];
}

export type WriteBackMode = 'new-version' | 'new-file' | 'new-location';

// ---------------------------------------------------------------------------
// Preferences schema (host-rendered settings modal)
// ---------------------------------------------------------------------------

export type PluginPreferenceType = 'textfield' | 'password' | 'checkbox' | 'dropdown';

export interface PluginPreference {
  /** Machine key stored in the host's config storage. */
  readonly name: string;
  /** Human-readable label for the settings UI. */
  readonly title: string;
  /** Optional longer description shown below the field. */
  readonly description?: string;
  readonly type: PluginPreferenceType;
  readonly required: boolean;
  /** Default value (for checkbox: `"true"` / `"false"`). */
  readonly default?: string;
  /** For `dropdown` type only — the available choices. */
  readonly options?: readonly DropdownOption[];
}

export interface DropdownOption {
  readonly label: string;
  readonly value: string;
}
