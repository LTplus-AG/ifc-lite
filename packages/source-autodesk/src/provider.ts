/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type {
  DownloadOptions, FileFilter, FileSourceProvider, ListOptions, ListProjectsOptions,
  Page, PluginContext, RevisionWatchResult, SourceContainer, SourceFile,
  SourceFileRef, SourceProject, SourceRevision,
} from '@ifc-lite/plugin-api';
import { AutodeskError, createApi, type AutodeskService } from './api.js';
import { AutodeskAuth } from './auth.js';
import { downloadFile, folders, getFile, listFiles, versions } from './files.js';
import { manifest } from './manifest.js';
import { listProjects } from './projects.js';
import { address, parseAddress } from './refs.js';
import { rememberedSites, rememberSite } from './remembered-sites.js';
import { proposals, proposalVersions } from './sites.js';

export interface AutodeskProviderOptions {
  /** Public application ID for static deployments. Never a client secret. */
  readonly clientId?: string;
  readonly service?: AutodeskService;
}
export class AutodeskProvider implements FileSourceProvider {
  readonly manifest;
  readonly auth: AutodeskAuth;
  constructor(private readonly options: AutodeskProviderOptions = {}) {
    this.manifest = manifest(options.clientId, Boolean(options.service));
    this.auth = new AutodeskAuth(options.service);
  }
  private api(ctx: PluginContext) { return createApi(ctx, () => this.auth.accessToken(ctx), this.options.service); }
  async listProjects(ctx: PluginContext, options?: ListProjectsOptions): Promise<Page<SourceProject>> {
    let page: Page<SourceProject>;
    try {
      page = await listProjects(this.api(ctx), options);
    } catch (error) {
      // Linked Forma sites do not need hub authorization; keep them reachable.
      if (!(error instanceof AutodeskError) || error.code !== 'app-not-authorized' || options?.query || options?.cursor) throw error;
      const identity = await this.auth.getIdentity(ctx);
      const sites = identity ? await rememberedSites(ctx, identity.id) : [];
      if (!sites.length) throw error;
      return { items: sites };
    }
    const identity = await this.auth.getIdentity(ctx);
    if (!identity) return page;
    if (options?.query && page.items[0]) {
      if (parseAddress(page.items[0].id).kind === 'site') await rememberSite(ctx, identity.id, page.items[0]);
    } else if (!options?.cursor) {
      const sites = await rememberedSites(ctx, identity.id);
      return { ...page, items: [...sites, ...page.items] };
    }
    return page;
  }
  async listContainers(ctx: PluginContext, projectId: string, parentId?: string, options?: ListOptions): Promise<Page<SourceContainer>> {
    const project = parseAddress(projectId);
    if (project.kind === 'site') return { items: parentId ? [] : [{
      id: address({ ...project, kind: 'proposals' }), name: 'Forma Site Design proposals', hasChildren: false,
    }] };
    return folders(this.api(ctx), project, parentId ? parseAddress(parentId) : undefined, options);
  }
  listFiles(ctx: PluginContext, projectId: string, containerId: string, filter?: FileFilter, options?: ListOptions): Promise<Page<SourceFile>> {
    const project = parseAddress(projectId);
    if (project.kind === 'site') return proposals(this.api(ctx), project, containerId, options, this.options.service?.imports.includes('proposal'));
    return listFiles(this.api(ctx), project, containerId, filter, options, this.options.service?.imports.includes('exchange'));
  }
  async download(ctx: PluginContext, ref: SourceFileRef, options?: DownloadOptions): Promise<ArrayBuffer> {
    options?.signal?.throwIfAborted();
    const project = parseAddress(ref.projectId);
    const file = project.kind === 'site' ? undefined : await getFile(this.api(ctx), project, ref, Boolean(this.options.service?.imports.includes('exchange')), options?.signal);
    const kind = project.kind === 'site' ? 'proposal' : file?.kind === 'exchange' ? 'exchange' : 'file';
    if (kind !== 'file') {
      const service = this.options.service;
      if (!service?.imports.includes(kind)) throw new AutodeskError('import-unavailable', `Native ${kind} import requires a configured artifact adapter. See Autodesk source setup.`);
      if (!ref.revisionId) throw new AutodeskError('revision-required', 'Choose a source revision before importing.');
      options?.onPhase?.('preparing');
      return service.importResource(ref, project.region, options);
    }
    if (file?.unavailableReason) throw new AutodeskError('unsupported', file.unavailableReason);
    return downloadFile(this.api(ctx), project, ref, options);
  }
  async listRevisions(ctx: PluginContext, ref: SourceFileRef, options?: ListOptions): Promise<Page<SourceRevision>> {
    const project = parseAddress(ref.projectId);
    if (project.kind === 'site') {
      return proposalVersions(this.api(ctx), project, ref.fileId, options);
    }
    return versions(this.api(ctx), project, ref, options);
  }
  async watchRevisions(ctx: PluginContext, refs: readonly SourceFileRef[], _cursor?: string, options?: ListOptions): Promise<RevisionWatchResult> {
    if (refs.length > 200) throw new AutodeskError('watch-limit', 'Check no more than 200 Autodesk models at once.');
    const api = this.api(ctx);
    const events: RevisionWatchResult['events'][number][] = [];
    // Local to this watch call: read each site's proposal pages lazily once
    // instead of starting from page 1 for every watched proposal.
    const sitePages = new Map<string, { byId: Map<string, string>; cursor?: string; seen: Set<string>; done: boolean }>();
    const accFiles = new Map<string, string | null>();
    for (const ref of refs) {
      const project = parseAddress(ref.projectId);
      options?.signal?.throwIfAborted();
      if (project.kind === 'site') {
        const siteKey = `${project.region}\0${project.project}`;
        let state = sitePages.get(siteKey);
        if (!state) {
          state = { byId: new Map(), cursor: undefined, seen: new Set(), done: false };
          sitePages.set(siteKey, state);
        }
        while (!state.done && !state.byId.has(ref.fileId)) {
          if (state.seen.size >= 100 || (state.cursor && state.seen.has(state.cursor))) {
            throw new AutodeskError('watch-limit', 'Forma proposal paging did not finish.');
          }
          if (state.cursor) state.seen.add(state.cursor);
          const page = await proposals(api, project, ref.containerId, { ...options, cursor: state.cursor, limit: 100 });
          for (const file of page.items) {
            if (!state.byId.has(file.id)) state.byId.set(file.id, file.currentRevisionId);
          }
          state.cursor = page.cursor;
          if (!state.cursor) state.done = true;
        }
        const latestRevisionId = state.byId.get(ref.fileId);
        if (latestRevisionId === undefined) events.push({ fileId: ref.fileId, latestRevisionId: ref.revisionId ?? '', deleted: true });
        else if (latestRevisionId !== ref.revisionId) events.push({ fileId: ref.fileId, latestRevisionId, previousRevisionId: ref.revisionId });
      } else {
        const itemKey = `${project.region}\0${project.project}\0${ref.fileId}`;
        let latestRevisionId = accFiles.get(itemKey);
        if (latestRevisionId === undefined) {
          try {
            latestRevisionId = (await getFile(api, project, { ...ref, revisionId: undefined }, false, options?.signal)).currentRevisionId;
          } catch (error) {
            if (error instanceof AutodeskError && error.status === 404) latestRevisionId = null;
            else throw error;
          }
          accFiles.set(itemKey, latestRevisionId);
        }
        if (latestRevisionId === null) events.push({ fileId: ref.fileId, latestRevisionId: ref.revisionId ?? '', deleted: true });
        else if (latestRevisionId !== ref.revisionId) events.push({ fileId: ref.fileId, latestRevisionId, previousRevisionId: ref.revisionId });
      }
    }
    return { events };
  }
  async testConnection(ctx: PluginContext) {
    const identity = await this.auth.getIdentity(ctx);
    return { ok: Boolean(identity), message: identity ? 'Connected to Autodesk. Project access also requires account integration provisioning.' : 'Sign in with Autodesk.' };
  }
}
