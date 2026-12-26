/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it } from 'vitest';
import { AutodeskProvider } from '../src/provider.js';
import { address } from '../src/refs.js';
import { AutodeskError, checkedPath, type AutodeskService } from '../src/api.js';
import type { PluginContext } from '@ifc-lite/plugin-api';

const project = address({ kind: 'project', project: 'b.project', hub: 'b.hub', region: 'EMEA' });
const folder = address({ kind: 'folder', project: 'b.project', hub: 'b.hub', region: 'EMEA', id: 'folder' });
const item = { id: 'item', type: 'items', attributes: { displayName: 'House.ifc' }, relationships: { tip: { data: { id: 'v2' } } } };
const version = (id: string, owner = 'item') => ({ id, type: 'versions', attributes: { displayName: 'House.ifc', versionNumber: id }, relationships: {
  item: { data: { id: owner } }, storage: { data: { id: `urn:adsk.objects:os.object:bucket/${id}.ifc` } },
} });
function harness(reply: (path: string) => unknown, identity = 'user') {
  const calls: { path: string; region: string }[] = [];
  const storage: string[] = [];
  const service: AutodeskService = {
    imports: [], identity: async () => ({ id: identity }), startSignIn: async () => { throw new Error('unused'); }, signOut: async () => {},
    request: async (path, region) => { calls.push({ path, region }); return reply(path); },
    downloadStorage: async (id) => { storage.push(id); return new TextEncoder().encode('ISO-10303-21;END-ISO-10303-21;').buffer; },
    importResource: async () => { throw new Error('No artifact adapter'); },
  };
  const ctx: PluginContext = { fetch: async () => { throw new Error('No browser auth in hosted mode'); }, fetchPublic: async () => { throw new Error('No signed URL in browser'); },
    getPreference: async () => undefined, storage: { get: async () => undefined, set: async () => {}, delete: async () => {}, keys: async () => [] },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  };
  return { provider: new AutodeskProvider({ service }), ctx, calls, storage };
}
describe('Autodesk native file sources', () => {
  it('explains that project queries require an Autodesk link before any request (#6825)', async () => {
    const h = harness(() => { throw new Error('Must not request'); });
    await expect(h.provider.listProjects(h.ctx, { query: 'House' })).rejects.toMatchObject({
      code: 'invalid-link', message: 'Paste an HTTPS Autodesk Docs or Forma Site Design project link.',
    });
    expect(h.calls).toEqual([]);
  });
  it('routes an EU hub using the documented attributes.region field (#6823)', async () => {
    const h = harness((path) => path === '/project/v1/hubs'
      ? { data: [{ id: 'b.eu-hub', attributes: { name: 'EU account', region: 'EMEA', extension: { data: {} } } }] }
      : { data: [{ id: 'b.eu-project', attributes: { name: 'EU project' } }] });
    const page = await h.provider.listProjects(h.ctx);
    expect(page.items[0].meta?.region).toBe('EMEA');
    expect(h.calls.find((call) => call.path.includes('/b.eu-hub/projects'))?.region).toBe('EMEA');
  });
  it('refuses unsupported hub regions rather than sending project requests to US (#6823)', async () => {
    const h = harness(() => ({ data: [{ id: 'b.other-hub', attributes: { name: 'Other account', region: 'CAN' } }] }));
    await expect(h.provider.listProjects(h.ctx)).rejects.toThrow('unsupported region: CAN');
    expect(h.calls).toEqual([{ path: '/project/v1/hubs', region: 'US' }]);
  });
  it('explains missing Custom Integrations when APS denies every hub region (#6823)', async () => {
    const denied = (region: string) => ({ HttpStatusCode: '403', ErrorCode: 'BIM360DM_ERROR', Title: `Unable to get hubs from BIM360DM ${region}.` });
    const h = harness(() => ({ data: [], meta: { warnings: [denied('US'), denied('EMEA')] } }));
    await expect(h.provider.listProjects(h.ctx)).rejects.toMatchObject({ code: 'app-not-authorized', status: 403 });
  });
  it('keeps linked Forma sites listed when no hub has authorized the app (#6823)', async () => {
    const h = harness((path) => path.includes('/sites/')
      ? { id: 'site', projectId: 'project', name: 'Linked site' }
      : { data: [], meta: { warnings: [{ HttpStatusCode: '403' }] } });
    const stored = new Map<string, string>();
    const ctx = { ...h.ctx, storage: {
      get: async (key: string) => stored.get(key), set: async (key: string, value: string) => { stored.set(key, value); },
      delete: async (key: string) => { stored.delete(key); }, keys: async () => [...stored.keys()],
    } };
    await h.provider.listProjects(ctx, { query: 'https://app.autodeskforma.eu/sites/site' });
    expect((await h.provider.listProjects(ctx)).items.map((p) => p.name)).toEqual(['Linked site']);
    // A pasted Docs link asks for one project; unrelated saved sites must not answer it.
    await expect(h.provider.listProjects(ctx, { query: 'https://acc.autodesk.com/docs/files/projects/11111111-2222-3333-4444-555555555555' }))
      .rejects.toMatchObject({ code: 'app-not-authorized' });
  });
  it('still reports an empty account without hub warnings as an empty list', async () => {
    const h = harness(() => ({ data: [] }));
    expect((await h.provider.listProjects(h.ctx)).items).toEqual([]);
  });
  it('downloads selected historical storage even when current tip has changed', async () => {
    const h = harness((path) => path.includes('/items/') ? { data: item, included: [version('v2')] } : { data: version('v1') });
    const bytes = await h.provider.download(h.ctx, { projectId: project, containerId: folder, fileId: 'item', revisionId: 'v1' });
    expect(new TextDecoder().decode(bytes)).toContain('ISO-10303-21');
    expect(h.storage).toEqual(['urn:adsk.objects:os.object:bucket/v1.ifc']);
    expect(h.calls.every((call) => call.region === 'EMEA')).toBe(true);
  });
  it('loads historical bytes without requesting a deleted current item', async () => {
    const h = harness((path) => {
      if (path.includes('/items/')) throw new Error('Current item is deleted');
      return { data: version('v1') };
    });
    await h.provider.download(h.ctx, { projectId: project, containerId: folder, fileId: 'item', revisionId: 'v1' });
    expect(h.storage).toEqual(['urn:adsk.objects:os.object:bucket/v1.ifc']);
  });
  it('refuses a version belonging to another item before fetching model bytes', async () => {
    const h = harness((path) => path.includes('/items/') ? { data: item, included: [version('v2')] } : { data: version('v1', 'other') });
    await expect(h.provider.download(h.ctx, { projectId: project, containerId: folder, fileId: 'item', revisionId: 'v1' })).rejects.toThrow('different resource');
    expect(h.storage).toEqual([]);
  });
  it('keeps a cursor on a filtered-empty page and returns only matching native files', async () => {
    const base = '/data/v1/projects/b.project/folders/folder/contents';
    const h = harness(() => ({ data: [item], included: [version('v2')], links: { next: { href: `https://developer.api.autodesk.com${base}?page[number]=2` } } }));
    const page = await h.provider.listFiles(h.ctx, project, folder, { namePatterns: ['*.glb'] });
    expect(page.items).toEqual([]); expect(page.cursor).toContain('page[number]=2');
    const matching = await h.provider.listFiles(h.ctx, project, folder, { namePatterns: ['*.IFC'] });
    expect(matching.items[0]).toMatchObject({ name: 'House.ifc', currentRevisionId: 'v2', containerId: folder });
  });
  it('rejects foreign and cross-folder pagination before making an authenticated request', async () => {
    const h = harness(() => { throw new Error('Must not request'); });
    await expect(h.provider.listFiles(h.ctx, project, folder, undefined, { cursor: 'https://evil.example/data' })).rejects.toThrow('unexpected continuation');
    expect(h.calls).toEqual([]);
    expect(() => checkedPath('/data/v1/projects/other/items', '/data/v1/projects/b.project/items')).toThrow();
  });
  it('rejects a folder address from another region before requesting data', async () => {
    const h = harness(() => { throw new Error('Must not request'); });
    const foreign = address({ kind: 'folder', project: 'b.project', hub: 'b.hub', region: 'US', id: 'folder' });
    await expect(h.provider.listFiles(h.ctx, project, foreign)).rejects.toThrow('do not match');
    expect(h.calls).toEqual([]);
  });
  it('checks the current tip even when the watched reference pins an older revision', async () => {
    const h = harness(() => ({ data: item, included: [version('v2')] }));
    const updates = await h.provider.watchRevisions(h.ctx, [{ projectId: project, containerId: folder, fileId: 'item', revisionId: 'v1' }]);
    expect(updates.events).toEqual([{ fileId: 'item', previousRevisionId: 'v1', latestRevisionId: 'v2' }]);
    expect(h.calls[0].path).toContain('/items/');
  });
  it('does not expose unsupported authoring files as loadable IFCs', async () => {
    const h = harness(() => ({ data: [{ ...item, attributes: { displayName: 'Architecture.rvt' } }], included: [{ ...version('v2'), attributes: { displayName: 'Architecture.rvt' } }] }));
    const page = await h.provider.listFiles(h.ctx, project, folder);
    expect(page.items[0].unavailableReason).toContain('Data Exchange'); expect(page.items[0].artifactName).toBeUndefined();
  });
  it('lists proposal revisions as native names and requires a configured importer', async () => {
    const site = address({ kind: 'site', project: 'pro_123', id: 'site', region: 'EMEA' });
    const h = harness(() => ({ results: [{ urn: 'urn:adsk-forma-elements:proposal:pro_123:design:123', properties: { name: 'Design A' } }], pagination: {} }));
    const containers = await h.provider.listContainers(h.ctx, site);
    const page = await h.provider.listFiles(h.ctx, site, containers.items[0].id);
    expect(page.items[0]).toMatchObject({ name: 'Design A', kind: 'proposal', artifactName: 'Design A.ifcx', currentRevisionId: 'urn:adsk-forma-elements:proposal:pro_123:design:123' });
    await expect(h.provider.download(h.ctx, { projectId: site, containerId: containers.items[0].id, fileId: page.items[0].id, revisionId: page.items[0].currentRevisionId })).rejects.toThrow('artifact adapter');
  });
});

it('remembers linked sites per signed-in identity without sharing account bookmarks', async () => {
  const h = harness((path) => path.includes('/sites/') ? { id: 'site', projectId: 'project', name: 'Private site' } : { data: [] });
  const stored = new Map<string, string>();
  const ctx = { ...h.ctx, storage: {
    get: async (key: string) => stored.get(key), set: async (key: string, value: string) => { stored.set(key, value); },
    delete: async (key: string) => { stored.delete(key); }, keys: async () => [...stored.keys()],
  } };
  await h.provider.listProjects(ctx, { query: 'https://app.autodeskforma.eu/sites/site' });
  const projects = await h.provider.listProjects(ctx);
  expect(projects.items.some((p) => p.name === 'Private site')).toBe(true);
  const other = harness(() => ({ data: [] }), 'other-user');
  const otherCtx = { ...other.ctx, storage: ctx.storage };
  expect((await other.provider.listProjects(otherCtx)).items).toEqual([]);
});

it('resolves documented Docs project links using account discovery and opens the linked folder', async () => {
  const id = '11111111-2222-3333-4444-555555555555';
  const h = harness((path) => path === '/project/v1/hubs' ? { data: [{ id: 'hub', attributes: { name: 'Account' } }] }
    : { data: [{ id: `b.${id}`, attributes: { name: 'Linked project' } }] });
  const page = await h.provider.listProjects(h.ctx, { query: `https://acc.autodesk.com/docs/files/projects/${id}?folderUrn=urn%3Aadsk.wipprod%3Afs.folder%3Afolder` });
  const areas = await h.provider.listContainers(h.ctx, page.items[0].id);
  expect(areas.items[0].name).toBe('Linked Autodesk folder');
  expect(decodeURIComponent(areas.items[0].id)).toContain('urn:adsk.wipprod:fs.folder:folder');
  expect(h.calls.every((call) => call.path.startsWith('/project/v1/'))).toBe(true);
});

it('detects current proposal changes without depending on revision-history sort order', async () => {
  const site = address({ kind: 'site', project: 'pro_123', id: 'site', region: 'EMEA' });
  const h = harness(() => ({ results: [{ urn: 'urn:adsk-forma-elements:proposal:pro_123:design:new', properties: { name: 'Design' } }] }));
  const updates = await h.provider.watchRevisions(h.ctx, [{ projectId: site, containerId: 'container',
    fileId: 'urn:adsk-forma-elements:proposal:pro_123:design', revisionId: 'urn:adsk-forma-elements:proposal:pro_123:design:old' }]);
  expect(updates.events[0].latestRevisionId).toBe('urn:adsk-forma-elements:proposal:pro_123:design:new');
  expect(h.calls[0].path).not.toContain('/revisions');
});

describe('watchRevisions site proposal caching and equivalence', () => {
  function formaSiteHarness(
    pagesBySite: Record<string, Array<{ results: Array<{ urn: string; properties: { name: string } }>; nextUrl?: string }>>,
    opts?: {
      onPath?: (path: string, region: string, signal?: AbortSignal) => unknown;
    },
  ) {
    const calls: { path: string; region: string }[] = [];
    const service: AutodeskService = {
      imports: [],
      identity: async () => ({ id: 'user' }),
      startSignIn: async () => { throw new Error('unused'); },
      signOut: async () => {},
      request: async (path, region, signal) => {
        signal?.throwIfAborted();
        calls.push({ path, region });
        if (opts?.onPath) {
          const override = opts.onPath(path, region, signal);
          if (override !== undefined) return override;
        }
        const url = new URL(path, 'https://developer.api.autodesk.com');
        if (url.pathname === '/forma/proposal/v1alpha/proposals') {
          const siteProject = url.searchParams.get('authcontext') ?? '';
          const offset = Number(url.searchParams.get('offset') ?? '0');
          const key = `${region}:${siteProject}`;
          const pages = pagesBySite[key] ?? [];
          const page = pages[offset] ?? { results: [] };
          return {
            results: page.results,
            pagination: page.nextUrl ? { nextUrl: page.nextUrl } : {},
          };
        }
        throw new Error(`Unhandled path: ${path}`);
      },
      downloadStorage: async () => { throw new Error('unused'); },
      importResource: async () => { throw new Error('unused'); },
    };
    const ctx: PluginContext = {
      fetch: async () => { throw new Error('unused'); },
      fetchPublic: async () => { throw new Error('unused'); },
      getPreference: async () => undefined,
      storage: { get: async () => undefined, set: async () => {}, delete: async () => {}, keys: async () => [] },
      log: { debug() {}, info() {}, warn() {}, error() {} },
    };
    return { provider: new AutodeskProvider({ service }), ctx, calls };
  }

  function makePages(siteProject: string, pageCount: number, perPage = 4) {
    return Array.from({ length: pageCount }, (_, p) => ({
      results: Array.from({ length: perPage }, (_, i) => {
        const idx = p * perPage + i;
        const rev = idx % 2 === 0 ? '2' : '1';
        return {
          urn: `urn:adsk-forma-elements:proposal:${siteProject}:p${idx}:${rev}`,
          properties: { name: `Proposal ${idx}` },
        };
      }),
      nextUrl: p + 1 < pageCount
        ? `/forma/proposal/v1alpha/proposals?authcontext=${siteProject}&limit=100&offset=${p + 1}`
        : undefined,
    }));
  }

  it('reads each Forma proposal page once per watchRevisions check instead of per proposal', async () => {
    const siteProject = 'pro_multi';
    const site = address({ kind: 'site', project: siteProject, id: 'site-1', region: 'US' });
    const containerId = address({ kind: 'proposals', project: siteProject, id: 'site-1', region: 'US' });
    const h = formaSiteHarness({ [`US:${siteProject}`]: makePages(siteProject, 3, 4) });
    const refs = [0, 3, 5, 8, 11].map((idx) => ({
      projectId: site,
      containerId,
      fileId: `urn:adsk-forma-elements:proposal:${siteProject}:p${idx}`,
      revisionId: `urn:adsk-forma-elements:proposal:${siteProject}:p${idx}:1`,
    }));

    const result = await h.provider.watchRevisions(h.ctx, refs);

    expect(h.calls).toHaveLength(3);
    expect(result.events).toEqual([
      {
        fileId: `urn:adsk-forma-elements:proposal:${siteProject}:p0`,
        latestRevisionId: `urn:adsk-forma-elements:proposal:${siteProject}:p0:2`,
        previousRevisionId: `urn:adsk-forma-elements:proposal:${siteProject}:p0:1`,
      },
      {
        fileId: `urn:adsk-forma-elements:proposal:${siteProject}:p8`,
        latestRevisionId: `urn:adsk-forma-elements:proposal:${siteProject}:p8:2`,
        previousRevisionId: `urn:adsk-forma-elements:proposal:${siteProject}:p8:1`,
      },
    ]);
  });

  it('stops paging as soon as every watched proposal has been found (no regression for 1 model on page 1)', async () => {
    const siteProject = 'pro_lazy';
    const site = address({ kind: 'site', project: siteProject, id: 'site-1', region: 'US' });
    const containerId = address({ kind: 'proposals', project: siteProject, id: 'site-1', region: 'US' });
    const h = formaSiteHarness(
      { [`US:${siteProject}`]: makePages(siteProject, 5, 4) },
      {
        onPath: (path) => {
          if (path.includes('offset=1')) throw new Error('Should not read page 2');
          return undefined;
        },
      },
    );

    const single = await h.provider.watchRevisions(h.ctx, [{
      projectId: site,
      containerId,
      fileId: `urn:adsk-forma-elements:proposal:${siteProject}:p0`,
      revisionId: `urn:adsk-forma-elements:proposal:${siteProject}:p0:1`,
    }]);
    expect(h.calls).toHaveLength(1);
    expect(single.events).toHaveLength(1);

    h.calls.length = 0;
    const threeOnPageOne = await h.provider.watchRevisions(h.ctx, [0, 1, 2].map((idx) => ({
      projectId: site,
      containerId,
      fileId: `urn:adsk-forma-elements:proposal:${siteProject}:p${idx}`,
      revisionId: `urn:adsk-forma-elements:proposal:${siteProject}:p${idx}:1`,
    })));
    expect(h.calls).toHaveLength(1);
    expect(threeOnPageOne.events).toHaveLength(2);
  });

  it('reports deleted proposals without re-reading an already exhausted site list', async () => {
    const siteProject = 'pro_gone';
    const site = address({ kind: 'site', project: siteProject, id: 'site-1', region: 'US' });
    const containerId = address({ kind: 'proposals', project: siteProject, id: 'site-1', region: 'US' });
    const h = formaSiteHarness({ [`US:${siteProject}`]: makePages(siteProject, 2, 2) });

    const result = await h.provider.watchRevisions(h.ctx, [
      { projectId: site, containerId, fileId: `urn:adsk-forma-elements:proposal:${siteProject}:gone-a`, revisionId: 'rev-a' },
      { projectId: site, containerId, fileId: `urn:adsk-forma-elements:proposal:${siteProject}:gone-b` },
    ]);

    expect(h.calls).toHaveLength(2);
    expect(result.events).toEqual([
      { fileId: `urn:adsk-forma-elements:proposal:${siteProject}:gone-a`, latestRevisionId: 'rev-a', deleted: true },
      { fileId: `urn:adsk-forma-elements:proposal:${siteProject}:gone-b`, latestRevisionId: '', deleted: true },
    ]);
  });

  it('propagates listing failures and watch-limit errors the same way as main', async () => {
    const siteProject = 'pro_fail';
    const site = address({ kind: 'site', project: siteProject, id: 'site-1', region: 'US' });
    const containerId = address({ kind: 'proposals', project: siteProject, id: 'site-1', region: 'US' });
    const h = formaSiteHarness(
      { [`US:${siteProject}`]: makePages(siteProject, 3, 2) },
      {
        onPath: (path) => {
          if (path.includes('offset=1')) throw new Error('HTTP 500');
          return undefined;
        },
      },
    );

    await expect(h.provider.watchRevisions(h.ctx, [
      { projectId: site, containerId, fileId: `urn:adsk-forma-elements:proposal:${siteProject}:p0`, revisionId: 'old' },
      { projectId: site, containerId, fileId: `urn:adsk-forma-elements:proposal:${siteProject}:p3`, revisionId: 'old' },
    ])).rejects.toThrow('HTTP 500');

    // Repeated cursor trips watch-limit even when multiple proposals are watched.
    const loopHarness = formaSiteHarness({
      [`US:${siteProject}`]: [
        {
          results: [{ urn: `urn:adsk-forma-elements:proposal:${siteProject}:p0:1`, properties: { name: 'P0' } }],
          nextUrl: `/forma/proposal/v1alpha/proposals?authcontext=${siteProject}&limit=100&offset=0`,
        },
      ],
    });
    await expect(loopHarness.provider.watchRevisions(loopHarness.ctx, [
      { projectId: site, containerId, fileId: `urn:adsk-forma-elements:proposal:${siteProject}:missing`, revisionId: 'r1' },
    ])).rejects.toMatchObject({ code: 'watch-limit' });
  });

  it('honours cancellation even when a later proposal is already in the cached page', async () => {
    const siteProject = 'pro_cancel';
    const site = address({ kind: 'site', project: siteProject, id: 'site-1', region: 'US' });
    const containerId = address({ kind: 'proposals', project: siteProject, id: 'site-1', region: 'US' });
    const controller = new AbortController();
    const h = formaSiteHarness(
      { [`US:${siteProject}`]: makePages(siteProject, 2, 4) },
      {
        onPath: () => {
          // Abort as soon as page 1 is served, before the second watched ref is resolved.
          controller.abort(new DOMException('cancelled', 'AbortError'));
          return undefined;
        },
      },
    );

    await expect(h.provider.watchRevisions(
      h.ctx,
      [
        { projectId: site, containerId, fileId: `urn:adsk-forma-elements:proposal:${siteProject}:p0`, revisionId: 'old' },
        { projectId: site, containerId, fileId: `urn:adsk-forma-elements:proposal:${siteProject}:p1`, revisionId: 'old' },
      ],
      undefined,
      { signal: controller.signal },
    )).rejects.toMatchObject({ name: 'AbortError' });
    expect(h.calls).toHaveLength(1);
  });

  it('matches reference behaviour across mixed regions, sites, ACC items, duplicates, and deleted entries', async () => {
    const siteUs = address({ kind: 'site', project: 'pro_shared', id: 's-us', region: 'US' });
    const siteEu = address({ kind: 'site', project: 'pro_shared', id: 's-eu', region: 'EMEA' });
    const cUs = address({ kind: 'proposals', project: 'pro_shared', id: 's-us', region: 'US' });
    const cEu = address({ kind: 'proposals', project: 'pro_shared', id: 's-eu', region: 'EMEA' });
    const pagesBySite = {
      'US:pro_shared': [
        {
          results: [
            { urn: 'urn:adsk-forma-elements:proposal:pro_shared:dup:first', properties: { name: 'Dup' } },
            { urn: 'urn:adsk-forma-elements:proposal:pro_shared:a:2', properties: { name: 'A' } },
          ],
          nextUrl: '/forma/proposal/v1alpha/proposals?authcontext=pro_shared&limit=100&offset=1',
        },
        {
          results: [
            { urn: 'urn:adsk-forma-elements:proposal:pro_shared:dup:second', properties: { name: 'Dup 2' } },
            { urn: 'urn:adsk-forma-elements:proposal:pro_shared:b:1', properties: { name: 'B' } },
          ],
        },
      ],
      'EMEA:pro_shared': [
        {
          results: [
            { urn: 'urn:adsk-forma-elements:proposal:pro_shared:a:9', properties: { name: 'EU A' } },
          ],
        },
      ],
    };

    const accItems: Record<string, { data: typeof item; included: ReturnType<typeof version>[] } | '404'> = {
      item: { data: item, included: [version('v2')] },
      gone: '404',
    };

    const h = formaSiteHarness(pagesBySite, {
      onPath: (path) => {
        const m = /^\/data\/v1\/projects\/[^/]+\/items\/([^?]+)/.exec(path);
        if (!m) return undefined;
        const id = decodeURIComponent(m[1]);
        const entry = accItems[id];
        if (entry === '404') throw new AutodeskError('http-404', 'Not found', 404);
        return entry;
      },
    });

    const refs = [
      // Duplicate ref for same US proposal with different pinned revisions
      { projectId: siteUs, containerId: cUs, fileId: 'urn:adsk-forma-elements:proposal:pro_shared:a', revisionId: 'urn:adsk-forma-elements:proposal:pro_shared:a:1' },
      { projectId: siteUs, containerId: cUs, fileId: 'urn:adsk-forma-elements:proposal:pro_shared:a', revisionId: 'urn:adsk-forma-elements:proposal:pro_shared:a:2' },
      // Same project string in EMEA must NOT read the US cache
      { projectId: siteEu, containerId: cEu, fileId: 'urn:adsk-forma-elements:proposal:pro_shared:a', revisionId: 'urn:adsk-forma-elements:proposal:pro_shared:a:1' },
      // Duplicate ID across pages: first occurrence ('first') wins
      { projectId: siteUs, containerId: cUs, fileId: 'urn:adsk-forma-elements:proposal:pro_shared:dup', revisionId: 'urn:adsk-forma-elements:proposal:pro_shared:dup:old' },
      // Proposal on page 2 (triggers page 2 fetch once)
      { projectId: siteUs, containerId: cUs, fileId: 'urn:adsk-forma-elements:proposal:pro_shared:b', revisionId: 'urn:adsk-forma-elements:proposal:pro_shared:b:0' },
      // ACC item repeated twice (should be deduped to 1 request) and a 404 ACC item repeated twice
      { projectId: project, containerId: folder, fileId: 'item', revisionId: 'v1' },
      { projectId: project, containerId: folder, fileId: 'item', revisionId: 'v2' },
      { projectId: project, containerId: folder, fileId: 'gone', revisionId: 'v1' },
      { projectId: project, containerId: folder, fileId: 'gone' },
      // Missing proposal in US
      { projectId: siteUs, containerId: cUs, fileId: 'urn:adsk-forma-elements:proposal:pro_shared:missing', revisionId: 'old' },
    ];

    const result = await h.provider.watchRevisions(h.ctx, refs);

    expect(result.events).toEqual([
      {
        fileId: 'urn:adsk-forma-elements:proposal:pro_shared:a',
        latestRevisionId: 'urn:adsk-forma-elements:proposal:pro_shared:a:2',
        previousRevisionId: 'urn:adsk-forma-elements:proposal:pro_shared:a:1',
      },
      {
        fileId: 'urn:adsk-forma-elements:proposal:pro_shared:a',
        latestRevisionId: 'urn:adsk-forma-elements:proposal:pro_shared:a:9',
        previousRevisionId: 'urn:adsk-forma-elements:proposal:pro_shared:a:1',
      },
      {
        fileId: 'urn:adsk-forma-elements:proposal:pro_shared:dup',
        latestRevisionId: 'urn:adsk-forma-elements:proposal:pro_shared:dup:first',
        previousRevisionId: 'urn:adsk-forma-elements:proposal:pro_shared:dup:old',
      },
      {
        fileId: 'urn:adsk-forma-elements:proposal:pro_shared:b',
        latestRevisionId: 'urn:adsk-forma-elements:proposal:pro_shared:b:1',
        previousRevisionId: 'urn:adsk-forma-elements:proposal:pro_shared:b:0',
      },
      {
        fileId: 'item',
        latestRevisionId: 'v2',
        previousRevisionId: 'v1',
      },
      {
        fileId: 'gone',
        latestRevisionId: 'v1',
        deleted: true,
      },
      {
        fileId: 'gone',
        latestRevisionId: '',
        deleted: true,
      },
      {
        fileId: 'urn:adsk-forma-elements:proposal:pro_shared:missing',
        latestRevisionId: 'old',
        deleted: true,
      },
    ]);
    // 2 pages for US + 1 page for EMEA + 2 distinct ACC item calls = 5 calls total
    expect(h.calls).toHaveLength(5);
  });

  it('handles empty refs and enforces the 200-model limit', async () => {
    const h = formaSiteHarness({});
    expect(await h.provider.watchRevisions(h.ctx, [])).toEqual({ events: [] });
    expect(h.calls).toHaveLength(0);

    const site = address({ kind: 'site', project: 'pro_x', id: 's', region: 'US' });
    const tooMany = Array.from({ length: 201 }, (_, i) => ({
      projectId: site, containerId: 'c', fileId: `urn:adsk-forma-elements:proposal:pro_x:p${i}`, revisionId: '1',
    }));
    await expect(h.provider.watchRevisions(h.ctx, tooMany)).rejects.toMatchObject({ code: 'watch-limit' });
    expect(h.calls).toHaveLength(0);
  });
});
