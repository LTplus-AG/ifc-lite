/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BuildagilProvider } from '../src/index.js';
import { MAX_SCANNED_DOCUMENTS } from '../src/scan.js';
import { ACCESS_TOKEN, createMockApi, manyDocuments, type MockWorld } from './buildagil-api-mock.js';

const doc = (guid: string, filename: string, folder_url: string, created: string, versions = 1) => ({
  guid, filename, folder_url, creation_date: created,
  versions: Array.from({ length: versions }, (_, i) => ({
    version_index: i + 1, version_number: `${i + 1}.0`, modified_date: `2026-03-0${i + 1}T00:00:00.000Z`, content: `${filename}@${i + 1}`,
  })),
});

const WORLD: MockWorld = {
  projects: [{ project_id: 'p1', name: 'Tower', number: 'T-01' }, { project_id: 'p2', name: 'Bridge' }],
  documents: {
    p1: [
      doc('a0000000-0000-4000-8000-000000000001', 'ARC.ifc', '/documents/models/architecture', '2026-01-01T00:00:00.000Z', 3),
      doc('a0000000-0000-4000-8000-000000000002', 'STR.ifczip', '/documents/models/structure/', '2026-01-02T00:00:00.000Z'),
      doc('a0000000-0000-4000-8000-000000000003', 'site.ifc', '/documents', '2026-01-03T00:00:00.000Z'),
      // Not a model: excluded by the type filter, its folder never appears.
      doc('a0000000-0000-4000-8000-000000000004', 'minutes.pdf', '/documents/protocols', '2026-01-04T00:00:00.000Z'),
      // Upper-case extension, as some uploads report it.
      { ...doc('a0000000-0000-4000-8000-000000000005', 'MEP.IFC', '/documents/models/mep', '2026-01-05T00:00:00.000Z'), file_type: 'IFC' },
    ],
    p2: [],
  },
};

function setup(world: MockWorld = WORLD) {
  const api = createMockApi(world);
  const provider = new BuildagilProvider({ clientId: 'client-1' });
  return { api, provider, ctx: api.createContext() };
}

describe('BuildagilProvider', () => {
  // Token managers are cached per client id for the page's lifetime (so a
  // sign-out reaches an in-flight refresh); each test starts signed out.
  beforeEach(async () => {
    const { provider, ctx } = setup();
    await provider.auth.signOut(ctx);
  });

  it('lists projects and filters them by name or number', async () => {
    const { api, provider, ctx } = setup();
    await api.signIn();
    expect((await provider.listProjects(ctx)).items.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect((await provider.listProjects(ctx, { query: 't-01' })).items.map((p) => p.name)).toEqual(['Tower']);
    expect(api.calls[0].url.toString()).toBe('https://openapi.buildagil.com/1.0/projects');
    expect(api.calls[0].headers.get('authorization')).toBe(`Bearer ${ACCESS_TOKEN}`);
  });

  it('builds the folder tree from model documents only, in one scan', async () => {
    const { api, provider, ctx } = setup();
    await api.signIn();
    const tree = (await provider.listContainers(ctx, 'p1')).items;
    expect(tree.map((f) => [f.id, f.parentId, f.hasChildren])).toEqual([
      ['/documents', undefined, true],
      ['/documents/models', '/documents', true],
      ['/documents/models/architecture', '/documents/models', false],
      ['/documents/models/mep', '/documents/models', false],
      ['/documents/models/structure', '/documents/models', false],
    ]);
    expect(tree[0].name).toBe('Documents');
    const files = await provider.listFiles(ctx, 'p1', '/documents/models/structure');
    expect(files.items.map((f) => [f.name, f.currentRevisionId, f.containerId])).toEqual([['STR.ifczip', '1', '/documents/models/structure']]);
    expect((await provider.listFiles(ctx, 'p1', '/documents')).items.map((f) => f.name)).toEqual(['site.ifc']);
    // Folders and files came from one cached scan.
    expect(api.calls.filter((c) => c.url.pathname.endsWith('/documents'))).toHaveLength(1);
    const filter = api.calls[0].url.searchParams.get('$filter') ?? '';
    expect(filter).toContain("file_type eq 'ifc'");
    expect(filter).toContain("file_type eq 'IFCZIP'");
  });

  it('scans past the 100-document page by creation time without losing or repeating any', async () => {
    const world: MockWorld = { projects: [{ project_id: 'big', name: 'Big' }], documents: { big: manyDocuments(250) } };
    const { api, provider, ctx } = setup(world);
    await api.signIn();
    const files = await provider.listFiles(ctx, 'big', '/documents/bulk', undefined, { limit: 500 });
    expect(files.items).toHaveLength(250);
    expect(new Set(files.items.map((f) => f.id)).size).toBe(250);
    const pages = api.calls.filter((c) => c.url.pathname.endsWith('/documents'));
    expect(pages).toHaveLength(3);
    expect(pages[1].url.searchParams.get('$filter')).toContain('creation_date ge 2026-01-01T00:01:39.000Z');
  });

  it('pages a folder in stable order without sorting it again on the same scan (#15259)', async () => {
    const documents = manyDocuments(8);
    const names = ['b.ifc', 'café.ifc', 'cafe\u0301.ifc', 'a.ifc', 'ignored.ifcx', 'd.ifc', 'z.ifc', 'outside.ifc'];
    for (const [i, document] of documents.entries()) document.filename = names[i];
    documents[7].folder_url = '/documents/other';
    const { api, provider, ctx } = setup({ projects: [{ project_id: 'p1', name: 'Tower' }], documents: { p1: documents } });
    await api.signIn();
    const folder = '/documents/bulk';
    const first = await provider.listFiles(ctx, 'p1', folder, undefined, { limit: 1 });
    expect(first.items.map((file) => file.name)).toEqual(['a.ifc']);

    const compare = vi.spyOn(String.prototype, 'localeCompare');
    let next;
    let comparisons: number;
    try {
      next = await provider.listFiles(ctx, 'p1', folder, { namePatterns: ['*.ifc'] }, { cursor: first.cursor, limit: 3 });
    } finally {
      comparisons = compare.mock.calls.length;
      compare.mockRestore();
    }
    expect(next.items.map((file) => file.id)).toEqual(documents.slice(0, 3).map((doc) => doc.guid));
    expect(next.cursor).toBe('4');
    expect(api.calls.filter((call) => call.url.pathname.endsWith('/documents'))).toHaveLength(1);
    expect(comparisons).toBe(0);
  });

  it('lists a project of exactly the cap, and refuses one above it (#8364 review)', async () => {
    const atCap = setup({ projects: [{ project_id: 'cap', name: 'Cap' }], documents: { cap: manyDocuments(MAX_SCANNED_DOCUMENTS) } });
    await atCap.api.signIn();
    const files = await atCap.provider.listFiles(atCap.ctx, 'cap', '/documents/bulk', undefined, { limit: 500 });
    expect(files.cursor).toBeDefined();
    const over = setup({ projects: [{ project_id: 'huge', name: 'Huge' }], documents: { huge: manyDocuments(MAX_SCANNED_DOCUMENTS + 1) } });
    await over.api.signIn();
    await expect(over.provider.listContainers(over.ctx, 'huge')).rejects.toThrow(/more than 5000 IFC documents/);
  });

  it('rejects a non-finite page limit instead of answering an empty, complete page (#8364 review)', async () => {
    const { api, provider, ctx } = setup();
    await api.signIn();
    await expect(provider.listFiles(ctx, 'p1', '/documents', undefined, { limit: Number.NaN })).rejects.toThrow(/paging limit/);
    const before = api.calls.length;
    await expect(provider.searchFiles(ctx, 'p1', 'arc', undefined, { limit: Number.NaN })).rejects.toThrow(/paging limit/);
    expect(api.calls.length).toBe(before);
  });

  it('stops instead of looping when a full page cannot advance the cursor', async () => {
    const tied = manyDocuments(150).map((d) => ({ ...d, creation_date: '2026-01-01T00:00:00.000Z' }));
    const { api, provider, ctx } = setup({ projects: [{ project_id: 't', name: 'T' }], documents: { t: tied } });
    await api.signIn();
    await expect(provider.listContainers(ctx, 't')).rejects.toThrow(/cannot continue/);
  });

  it('lists revisions newest first and downloads a named revision by its index', async () => {
    const { api, provider, ctx } = setup();
    await api.signIn();
    const ref = { projectId: 'p1', containerId: '/documents/models/architecture', fileId: 'a0000000-0000-4000-8000-000000000001' };
    const revisions = await provider.listRevisions(ctx, ref);
    expect(revisions.items.map((r) => [r.id, r.label])).toEqual([['3', 'Version 3.0'], ['2', 'Version 2.0'], ['1', 'Version 1.0']]);
    const progress: number[] = [];
    const old = await provider.download(ctx, { ...ref, revisionId: '1' }, { onProgress: (received) => progress.push(received) });
    expect(new TextDecoder().decode(old)).toBe('ARC.ifc@1');
    expect(progress.at(-1)).toBe('ARC.ifc@1'.length);
    expect(new TextDecoder().decode(await provider.download(ctx, ref))).toBe('ARC.ifc@3');
    expect(api.calls.at(-1)?.url.pathname).toBe('/1.0/projects/p1/documents/a0000000-0000-4000-8000-000000000001');
    await expect(provider.download(ctx, { ...ref, revisionId: '../x' })).rejects.toThrow(/Invalid buildagil revision/);
  });

  it('searches through POST /1.0/search, keeps model files, and pages by offset', async () => {
    const { api, provider, ctx } = setup();
    await api.signIn();
    const first = await provider.searchFiles(ctx, 'p1', 'i', undefined, { limit: 2 });
    const call = api.calls.at(-1)!;
    expect(call.method).toBe('POST');
    expect(JSON.parse(call.body)).toEqual({ targets: ['Document'], search_text: 'i', project_ids: ['p1'], limit: 2, offset: 0 });
    expect(first.cursor).toBe('2');
    const second = await provider.searchFiles(ctx, 'p1', 'i', undefined, { cursor: first.cursor, limit: 2 });
    const names = [...first.items, ...second.items].map((f) => f.name);
    expect(names).not.toContain('minutes.pdf');
    expect(names).toContain('site.ifc');
  });

  it('keeps paging search when the response carries no total_count (#8364 review)', async () => {
    const api = createMockApi(WORLD, 'client-1', { searchWithoutTotal: true });
    const provider = new BuildagilProvider({ clientId: 'client-1' });
    const ctx = api.createContext();
    await api.signIn();
    const names: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await provider.searchFiles(ctx, 'p1', 'i', undefined, { cursor, limit: 2 });
      names.push(...page.items.map((f) => f.name));
      cursor = page.cursor;
      pages++;
    } while (cursor && pages < 10);
    // All five documents match 'i' (pages of 2, 2, 1); every model among them is reached.
    expect(names.sort()).toEqual(['ARC.ifc', 'MEP.IFC', 'STR.ifczip', 'site.ifc']);
    expect(pages).toBe(3);
  });

  it('one caller aborting does not abort the scan another caller shares (#8364 review)', async () => {
    const world: MockWorld = { projects: [{ project_id: 'big', name: 'Big' }], documents: { big: manyDocuments(250) } };
    const { api, provider, ctx } = setup(world);
    await api.signIn();
    const first = new AbortController();
    const abandoned = provider.listContainers(ctx, 'big', undefined, { signal: first.signal });
    const second = provider.listFiles(ctx, 'big', '/documents/bulk', undefined, { limit: 500 });
    first.abort(new DOMException('folder changed', 'AbortError'));
    await expect(abandoned).rejects.toThrow(/folder changed/);
    expect((await second).items).toHaveLength(250);
    // One scan served both callers and stays cached.
    const scanPages = () => api.calls.filter((c) => c.url.pathname.endsWith('/documents')).length;
    expect(scanPages()).toBe(3);
    await provider.listContainers(ctx, 'big');
    expect(scanPages()).toBe(3);
  });

  it('keeps search offsets within the API cap of 50000 (#8364 review)', async () => {
    const world: MockWorld = { projects: [{ project_id: 'big', name: 'Big' }], documents: { big: manyDocuments(50_400) } };
    const { api, provider, ctx } = setup(world);
    await api.signIn();
    const before = api.calls.length;
    await expect(provider.searchFiles(ctx, 'big', 'model', undefined, { cursor: '50001', limit: 200 })).rejects.toThrow(/search cursor/);
    expect(api.calls.length).toBe(before);
    expect((await provider.searchFiles(ctx, 'big', 'model', undefined, { cursor: '49800', limit: 200 })).cursor).toBe('50000');
    // The page at the cap is the last one the API can serve.
    expect((await provider.searchFiles(ctx, 'big', 'model', undefined, { cursor: '50000', limit: 200 })).cursor).toBeUndefined();
  });

  it('reports a rejected session as needing a new sign-in', async () => {
    const { provider, ctx, api } = setup();
    await expect(provider.listProjects(ctx)).rejects.toThrow(/Not signed in|sign in/i);
    await api.storage.set('buildagil:tokens', JSON.stringify({ accessToken: 'stale', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 }));
    await expect(provider.listProjects(ctx)).rejects.toMatchObject({ status: 401, reauthenticationRequired: true });
  });

  it('forgets cached scans on sign-out', async () => {
    const { api, provider, ctx } = setup();
    await api.signIn();
    await provider.listContainers(ctx, 'p1');
    await provider.auth.signOut(ctx);
    expect(await provider.auth.getIdentity(ctx)).toBeNull();
    await expect(provider.listContainers(ctx, 'p1')).rejects.toThrow();
  });
});
