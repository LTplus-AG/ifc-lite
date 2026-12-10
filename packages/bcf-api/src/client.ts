/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  FoundationApiClient,
  findFoundationApiBaseUrl,
  type FoundationApiClientOptions,
  type FoundationRequestOptions,
} from '@ifc-lite/opencde-foundation';
import type {
  BcfApiVersion,
  BcfAuthInfo,
  BcfColoringResponse,
  BcfCommentDto,
  BcfCommentWriteDto,
  BcfCurrentUser,
  BcfExtensionsDto,
  BcfProjectDto,
  BcfSelectionResponse,
  BcfTopicDto,
  BcfTopicWriteDto,
  BcfViewpointDto,
  BcfVisibilityResponse,
} from './types.js';

/**
 * `normalizeApiBaseUrl` under its historical BCF name: base-URL cleanup
 * (trailing slash, pasted version segment, query/fragment) is Foundation
 * API-generic, not BCF-specific — see `@ifc-lite/opencde-foundation`.
 */
export { normalizeApiBaseUrl as normalizeBcfBaseUrl } from '@ifc-lite/opencde-foundation';

export interface BcfApiClientOptions extends FoundationApiClientOptions {
  /** Server base URL up to but excluding the version segment, e.g. `https://example.com/bcf`. */
  baseUrl: string;
  /**
   * BCF API version segment; defaults to '2.1'. Take it from
   * `discoverBcfService` or `negotiateBcfVersion` rather than hardcoding it:
   * '3.0' also moves `getAuthInfo` and `getCurrentUser` to the Foundation API.
   */
  version?: string;
}

/** What a client speaks when not told otherwise, and what negotiation falls back to. */
export const DEFAULT_BCF_VERSION = '2.1';

/** A caller-given version, trimmed; `undefined` when none or blank. */
export function givenBcfVersion(version: string | undefined): string | undefined {
  return version?.trim() || undefined;
}

/**
 * The server base a BCF base URL sits under. BCF API paths are
 * `/bcf/{version}` and Foundation API paths `/foundation/...` under the same
 * server base, so a base ending in `/bcf` names it; any other base does not
 * say, and `undefined` is returned.
 */
export function bcfServerRoot(baseUrl: string): string | undefined {
  return baseUrl.endsWith('/bcf') ? baseUrl.slice(0, -'/bcf'.length) : undefined;
}

/**
 * Server bases whose `/foundation/...` may serve a BCF base URL's Foundation
 * API, in the order to try them: beside a trailing `/bcf` (a server mounted
 * under a shared prefix, `https://host/cde/bcf` -> `https://host/cde`), then
 * the origin, where Foundation API §2.1 serves `/foundation/versions` however
 * the BCF API itself is relocated (`https://host/somepath/bcf`).
 */
export function foundationRoots(baseUrl: string): string[] {
  const roots: string[] = [];
  const sibling = bcfServerRoot(baseUrl);
  if (sibling !== undefined) roots.push(sibling);
  try {
    const { origin } = new URL(baseUrl);
    if (!roots.includes(origin)) roots.push(origin);
  } catch {
    // swallow-ok: unparseable base URL has no origin to allowlist; requests fail on their own
  }
  return roots;
}

/** Foundation API version BCF API 3.0 was released against; used when the server does not say. */
const FOUNDATION_FALLBACK_VERSION = '1.0';

/**
 * Per-request transport controls. A write rejected after dispatch (abort,
 * timeout, lost connection) has an unknown server outcome; callers must
 * reconcile before sending it again.
 */
export type BcfRequestOptions = Pick<FoundationRequestOptions, 'signal' | 'timeoutMs' | 'headers'>;

/** OData-style query options of the BCF API topics collection. */
export interface TopicQueryOptions {
  filter?: string;
  orderby?: string;
  top?: number;
  skip?: number;
}

/**
 * Typed client for the buildingSMART BCF API (OpenCDE) REST services,
 * versions 2.1 and 3.0. Every method has the same signature on both; the
 * `version` option is the one place the difference is chosen:
 *
 * - 3.0 serves `/auth` and `/current-user` from the Foundation API
 *   (`/foundation/{version}/...`) instead of under `/bcf/{version}`;
 * - 3.0 renamed the extensions' `user_id_type` to `users`
 *   (`getExtensions` returns both names on either version);
 * - 3.0 topics carry a `server_assigned_id`, 3.0 comments no
 *   `reply_to_comment_guid`. Both are optional fields on the shared DTOs.
 *
 * Extends `FoundationApiClient`: URL building, Bearer token injection, and
 * error mapping, plus `getVersions`, are the Foundation API's own and are
 * inherited rather than reimplemented here.
 */
export class BcfApiClient extends FoundationApiClient {
  /** 3.0 only: the Foundation API base (`.../foundation/1.0`), once read from the server. */
  private foundationBase?: string;

  constructor(options: BcfApiClientOptions) {
    // A blank version names none; speaking it would build `{base}//projects`.
    super({ ...options, version: givenBcfVersion(options.version) ?? DEFAULT_BCF_VERSION, errorLabel: 'BCF', errorNamespace: 'Bcf' });
  }

  /** OAuth2 discovery document: `/bcf/2.1/auth`, or the Foundation API's `/auth` on 3.0. */
  override getAuthInfo(): Promise<BcfAuthInfo> {
    return this.version === '3.0' ? this.requestFoundationJson('/auth') : super.getAuthInfo();
  }

  /** Signed-in user: `/bcf/2.1/current-user`, or the Foundation API's `/current-user` on 3.0. */
  override getCurrentUser(): Promise<BcfCurrentUser> {
    return this.version === '3.0' ? this.requestFoundationJson('/current-user') : super.getCurrentUser();
  }

  /**
   * BCF's `/versions` listing, typed as it always was. Its entries carry no
   * `api_id`; that field belongs to `/foundation/versions` (#5438 review).
   */
  override getVersions(): Promise<BcfApiVersion[]> {
    return super.getVersions();
  }

  // -- Projects --------------------------------------------------------------

  getProjects(): Promise<BcfProjectDto[]> {
    return this.requestJsonAt<BcfProjectDto[]>('/projects');
  }

  getProject(projectId: string, request: BcfRequestOptions = {}): Promise<BcfProjectDto> {
    return this.requestJsonAt<BcfProjectDto>(`/projects/${encodeURIComponent(projectId)}`, request);
  }

  async getExtensions(projectId: string, request: BcfRequestOptions = {}): Promise<BcfExtensionsDto> {
    const extensions = await this.requestJsonAt<BcfExtensionsDto>(
      `/projects/${encodeURIComponent(projectId)}/extensions`,
      request,
    );
    // 2.1 names the assignable users `user_id_type`, 3.0 `users`; the
    // version's own name wins when a server sends both.
    const users = this.version === '3.0'
      ? extensions.users ?? extensions.user_id_type
      : extensions.user_id_type ?? extensions.users;
    return users === undefined ? extensions : { ...extensions, users, user_id_type: users };
  }

  // -- Topics ----------------------------------------------------------------

  getTopics(
    projectId: string,
    options: TopicQueryOptions = {},
    request: BcfRequestOptions = {},
  ): Promise<BcfTopicDto[]> {
    return this.requestJsonAt<BcfTopicDto[]>(`/projects/${encodeURIComponent(projectId)}/topics`, {
      ...request,
      query: {
        $filter: options.filter,
        $orderby: options.orderby,
        $top: options.top,
        $skip: options.skip,
      },
    });
  }

  getTopic(projectId: string, topicGuid: string, request: BcfRequestOptions = {}): Promise<BcfTopicDto> {
    return this.requestJsonAt<BcfTopicDto>(this.topicPath(projectId, topicGuid), request);
  }

  createTopic(
    projectId: string,
    topic: BcfTopicWriteDto,
    request: BcfRequestOptions = {},
  ): Promise<BcfTopicDto> {
    return this.requestJsonAt<BcfTopicDto>(`/projects/${encodeURIComponent(projectId)}/topics`, {
      ...request,
      method: 'POST',
      body: topic,
    });
  }

  updateTopic(
    projectId: string,
    topicGuid: string,
    topic: BcfTopicWriteDto,
    request: BcfRequestOptions = {},
  ): Promise<BcfTopicDto> {
    return this.requestJsonAt<BcfTopicDto>(this.topicPath(projectId, topicGuid), {
      ...request,
      method: 'PUT',
      body: topic,
    });
  }

  // -- Comments --------------------------------------------------------------

  getComments(
    projectId: string,
    topicGuid: string,
    request: BcfRequestOptions = {},
  ): Promise<BcfCommentDto[]> {
    return this.requestJsonAt<BcfCommentDto[]>(`${this.topicPath(projectId, topicGuid)}/comments`, request);
  }

  createComment(
    projectId: string,
    topicGuid: string,
    comment: BcfCommentWriteDto,
    request: BcfRequestOptions = {},
  ): Promise<BcfCommentDto> {
    return this.requestJsonAt<BcfCommentDto>(`${this.topicPath(projectId, topicGuid)}/comments`, {
      ...request,
      method: 'POST',
      body: comment,
    });
  }

  // -- Viewpoints ------------------------------------------------------------

  getViewpoints(projectId: string, topicGuid: string): Promise<BcfViewpointDto[]> {
    return this.requestJsonAt<BcfViewpointDto[]>(
      `${this.topicPath(projectId, topicGuid)}/viewpoints`,
    );
  }

  getViewpoint(
    projectId: string,
    topicGuid: string,
    viewpointGuid: string,
    request: BcfRequestOptions = {},
  ): Promise<BcfViewpointDto> {
    return this.requestJsonAt<BcfViewpointDto>(
      this.viewpointPath(projectId, topicGuid, viewpointGuid),
      request,
    );
  }

  createViewpoint(
    projectId: string,
    topicGuid: string,
    viewpoint: BcfViewpointDto,
    request: BcfRequestOptions = {},
  ): Promise<BcfViewpointDto> {
    return this.requestJsonAt<BcfViewpointDto>(
      `${this.topicPath(projectId, topicGuid)}/viewpoints`,
      { ...request, method: 'POST', body: viewpoint },
    );
  }

  getViewpointSelection(
    projectId: string,
    topicGuid: string,
    viewpointGuid: string,
  ): Promise<BcfSelectionResponse> {
    return this.requestJsonAt<BcfSelectionResponse>(
      `${this.viewpointPath(projectId, topicGuid, viewpointGuid)}/selection`,
    );
  }

  getViewpointColoring(
    projectId: string,
    topicGuid: string,
    viewpointGuid: string,
  ): Promise<BcfColoringResponse> {
    return this.requestJsonAt<BcfColoringResponse>(
      `${this.viewpointPath(projectId, topicGuid, viewpointGuid)}/coloring`,
    );
  }

  getViewpointVisibility(
    projectId: string,
    topicGuid: string,
    viewpointGuid: string,
  ): Promise<BcfVisibilityResponse> {
    return this.requestJsonAt<BcfVisibilityResponse>(
      `${this.viewpointPath(projectId, topicGuid, viewpointGuid)}/visibility`,
    );
  }

  /** Snapshot image (PNG/JPEG) of a viewpoint, as served by the server. */
  async getViewpointSnapshot(
    projectId: string,
    topicGuid: string,
    viewpointGuid: string,
  ): Promise<Blob> {
    const response = await this.send(
      `${this.viewpointPath(projectId, topicGuid, viewpointGuid)}/snapshot`,
      {},
    );
    return response.blob();
  }

  private async requestFoundationJson<T>(path: string): Promise<T> {
    return this.requestJson<T>(`${await this.foundationBaseUrl()}${path}`);
  }

  /**
   * The Foundation API base the server lists (read anonymously: the listing
   * is public), tried at each of {@link foundationRoots}; `/foundation/1.0`
   * under the first root when none lists one. Only a listed base is cached,
   * so a failed lookup is retried on the next call.
   */
  private async foundationBaseUrl(): Promise<string> {
    if (this.foundationBase !== undefined) return this.foundationBase;
    const roots = foundationRoots(this.baseUrl);
    for (const root of roots) {
      const listed = await findFoundationApiBaseUrl({ baseUrl: root, fetchFn: this.fetchFn });
      if (listed !== undefined) {
        this.foundationBase = listed;
        return listed;
      }
    }
    return `${roots[0] ?? this.baseUrl}/foundation/${FOUNDATION_FALLBACK_VERSION}`;
  }

  private topicPath(projectId: string, topicGuid: string): string {
    return `/projects/${encodeURIComponent(projectId)}/topics/${encodeURIComponent(topicGuid)}`;
  }

  private viewpointPath(projectId: string, topicGuid: string, viewpointGuid: string): string {
    return `${this.topicPath(projectId, topicGuid)}/viewpoints/${encodeURIComponent(viewpointGuid)}`;
  }
}
