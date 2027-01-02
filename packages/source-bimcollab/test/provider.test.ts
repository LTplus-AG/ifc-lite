/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect, vi } from 'vitest';
import type { PluginContext } from '@ifc-lite/plugin-api';
import { BimcollabProvider, RelayBimcollabTransport, DirectBimcollabTransport, BimcollabHttpError,
  spaceIdFromAccessToken, spaceLabelFromServerUrl } from '../src/index.js';

const guid = '12345678-1234-1234-1234-123456789abc';
const session = { spaceGuid: guid, spaceLabel: 'demo', getAccessToken: async () => 'secret-token' };
const structure = { locations: [{ locationId: 'loc', name: 'Location', projects: [
  { projectId: 'p', name: 'Project', projectPhases: [] },
  { projectId: 'phased', name: 'Phased', projectPhases: [{ projectPhaseId: 'phase', name: 'Design' }] },
] }] };
const version = { documentVersionId: 'v', documentId: 'd', versionNumber: '1', versionDate: '2026-01-01', fileName: 'model.ifczip' };
const document = { documentId: 'd', documentNumber: 'D1', latestVersion: version };
const record = { documentId: 1, documentNumber: 'D1', versionNumber: '1', versionId: 42, fileName: 'model.ifczip',
  allowDownload: true, locationId: 2, locationName: 'Location', projectId: 1, projectName: 'Project', projectPhaseName: null };
const ref = { projectId: 'p', containerId: 'root', fileId: 'd' };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
function setup(options: { fallback?: boolean; records?: unknown[]; byLocation?: Record<number, unknown[]>; versions?: unknown[]; indexStatus?: Record<number, number>; everyLocation?: boolean; structure?: unknown; legacy?: boolean } = {}) {
  const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer secret-token');
    expect(init?.credentials).toBe('omit');
    expect(init?.redirect).toBe('error');
    if (url.endsWith('project-structure')) return json(options.structure ?? structure);
    if (url.includes('/document-versions') && !url.endsWith('/download')) return json(options.versions ?? [version]);
    if (url.includes('/index?')) {
      const locationId = Number(new URL(url, 'https://x').searchParams.get('locationId'));
      const status = options.indexStatus?.[locationId];
      if (status) return json({ error: 'upstream_error' }, status);
      // Default: the space's only populated location is 2.
      const records = options.everyLocation ? [{ ...record, documentNumber: `other-${locationId}` }]
        : options.byLocation ? options.byLocation[locationId] ?? [] : locationId === 2 ? options.records ?? [record] : [];
      return json({ records });
    }
    if (url.includes('/space/') && /\/download\/\d+$/.test(url)) return new Response('IFC');
    if (url.endsWith('/download')) return options.legacy === false ? json({ downloadUrl: 'https://storage.blob.core.windows.net/model?sas=private' })
      : json('No download URL available for this document', 404);
    if (url.includes('/documents?')) return json([document]);
    throw new Error(`Unexpected fake route: ${url}`);
  });
  const fetchPublic = vi.fn<PluginContext['fetchPublic']>(async (_url, init) => {
    expect(init).not.toHaveProperty('headers');
    return new Response('IFC');
  });
  const ctx: PluginContext = { fetch: fetchFn, fetchPublic, getPreference: async () => undefined,
    storage: { get: async () => undefined, set: async () => undefined, delete: async () => undefined, keys: async () => [] },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } };
  const provider = new BimcollabProvider({ session, transport: new RelayBimcollabTransport('/api/bimcollab', fetchFn), legacyDownloadFallback: options.fallback });
  return { ctx, provider, fetchFn, fetchPublic };
}

describe('BIMcollab source provider (fake transport only)', () => {
  it('maps locations and projects and retains location identity', async () => {
    const { provider, ctx } = setup();
    expect((await provider.listProjects(ctx)).items[0]).toEqual({ id: 'p', name: 'Project', meta: { locationId: 'loc', locationName: 'Location' } });
    expect((await provider.listProjects(ctx, { query: 'phased' })).items).toHaveLength(1);
  });
  it('always lists the project-level container, then its phases', async () => {
    const { provider, ctx } = setup();
    expect((await provider.listContainers(ctx, 'p')).items).toEqual([{ id: 'root', name: 'Project', hasChildren: false }]);
    // A phased project still offers its project-level documents first.
    expect((await provider.listContainers(ctx, 'phased')).items.map(item => item.id)).toEqual(['root', 'phase']);
    expect((await provider.listContainers(ctx, 'phased', 'phase')).items).toEqual([]);
  });
  it('pages raw documents before filtering, clamps page sizes, routes phase listings and search', async () => {
    const { provider, ctx, fetchFn } = setup();
    const docs = [document, ...['x.ifc', 'x.IFCXML', 'x.ifcx', 'x.pdf'].map((name, i) => ({ ...document, documentId: String(i), latestVersion: { ...version, fileName: name } })),
      { ...document, archived: true }, { ...document, confidential: true }];
    fetchFn.mockResolvedValueOnce(json(docs));
    const page = await provider.listFiles(ctx, 'p', 'phase', undefined, { limit: 7 });
    expect(page.items.map(f => f.name)).toEqual(['model.ifczip', 'x.ifc', 'x.IFCXML', 'x.ifcx']);
    expect(page.cursor).toBe('7');
    await provider.listFiles(ctx, 'p', 'phase', undefined, { cursor: page.cursor, limit: 1000 });
    expect(String(fetchFn.mock.calls.at(-1)?.[0])).toContain('project-phases/phase/documents?limit=100&offset=7');
    await provider.searchFiles(ctx, 'p', 'A & B');
    expect(String(fetchFn.mock.calls.at(-1)?.[0])).toContain('searchText=A+%26+B');
    await expect(provider.listFiles(ctx, 'p', 'root', undefined, { cursor: '-1' })).rejects.toThrow('paging');
  });
  it('applies filename filters and lists versions', async () => {
    const { provider, ctx } = setup();
    expect((await provider.listFiles(ctx, 'p', 'root', { namePatterns: ['*.ifc'] })).items).toHaveLength(0);
    expect((await provider.listRevisions(ctx, ref)).items).toEqual([{ id: 'v', label: '1', createdAt: '2026-01-01' }]);
  });
  it('uses credential-free presigned fetch and reports actual bytes', async () => {
    const { provider, ctx, fetchPublic } = setup({ legacy: false });
    const onProgress = vi.fn();
    const signal = new AbortController().signal;
    expect(new TextDecoder().decode(await provider.download(ctx, ref, { signal, onProgress }))).toBe('IFC');
    expect(fetchPublic).toHaveBeenCalledWith(expect.stringContaining('https://storage.blob.core.windows.net/'), { signal });
    expect(onProgress).toHaveBeenLastCalledWith(3, 3);
  });
  it('never turns a malformed link into a public request or an index lookup (#15514)', async () => {
    for (const downloadUrl of [null, 'bad-link?sig=private', 'http://cdn.invalid/file', 'https://user:private@cdn.invalid/file']) {
      const { ctx, fetchFn, fetchPublic } = setup();
      fetchFn.mockResolvedValueOnce(json({ downloadUrl }));
      const provider = new BimcollabProvider({ session, canFetchPublicHost: () => false });
      await expect(provider.download(ctx, ref)).rejects.toThrow(/^BIMcollab returned an invalid HTTPS download URL\.$/);
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(fetchPublic).not.toHaveBeenCalled();
    }
  });
  it('a blocked link cannot bypass disabled fallback, download permission or unique matching (#15514)', async () => {
    for (const [enabled, records, message] of [
      [false, [record], 'host is not allowed'],
      [true, [{ ...record, allowDownload: false }], 'does not allow'],
      [true, [record, { ...record, versionId: 43 }], 'cannot tell these documents apart'],
    ] as const) {
      const { ctx, fetchFn, fetchPublic } = setup({ records: [...records] });
      fetchFn.mockResolvedValueOnce(json({ downloadUrl: 'https://cdn.invalid/file?sig=private' }));
      const provider = new BimcollabProvider({ session, canFetchPublicHost: () => false, legacyDownloadFallback: enabled });
      await expect(provider.download(ctx, ref)).rejects.toThrow(message);
      expect(fetchPublic).not.toHaveBeenCalled();
      if (!enabled) expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(fetchFn.mock.calls.some(([path]) => String(path).includes('/space/demo/download/'))).toBe(false);
    }
  });
  it('never attaches bearer credentials to a SAS URL in the concrete fetchPublic adapter', async () => {
    const { provider, ctx } = setup({ legacy: false });
    // Pass the provider's init through untouched, so a regression that adds
    // Authorization (or any header) to the SAS fetch is observed here.
    const seen: unknown[] = [];
    const publicFetch: typeof ctx.fetchPublic = async (_url, init) => {
      seen.push(init);
      return new Response('IFC');
    };
    await provider.download({ ...ctx, fetchPublic: publicFetch }, ref);
    expect(seen).toHaveLength(1);
    const init = seen[0] as Record<string, unknown> | undefined;
    expect(init && 'headers' in init ? new Headers(init.headers as HeadersInit).has('Authorization') : false).toBe(false);
    expect(init && 'headers' in init).toBe(false);
  });
  it('falls back on the specific 404, reads every candidate location once, caches the index and downloads numeric version', async () => {
    const { provider, ctx, fetchFn } = setup();
    expect(new TextDecoder().decode(await provider.download(ctx, ref))).toBe('IFC');
    await provider.download(ctx, ref);
    const indexes = fetchFn.mock.calls.map(call => String(call[0])).filter(url => url.includes('/index?'));
    // Every location id 1–100 is read once; the second download uses the cache.
    expect(indexes).toEqual(Array.from({ length: 100 }, (_, i) => `/api/bimcollab/space/demo/index?locationId=${i + 1}`));
    expect(fetchFn.mock.calls.filter(call => String(call[0]).endsWith('/space/demo/download/42'))).toHaveLength(2);
  });
  it('reuses one cached scan for every project in the space (no stale per-project filter)', async () => {
    const phaseRecord = { ...record, versionId: 43, projectId: null, projectName: null, projectPhaseName: 'Design' };
    const { provider, ctx, fetchFn } = setup({ records: [record, phaseRecord] });
    expect(new TextDecoder().decode(await provider.download(ctx, ref))).toBe('IFC');
    const phased = { projectId: 'phased', containerId: 'phase', fileId: 'd' };
    expect(new TextDecoder().decode(await provider.download(ctx, phased))).toBe('IFC');
    // Second project within the TTL: no rescan, and its own row (43) is downloaded.
    expect(fetchFn.mock.calls.filter(call => String(call[0]).includes('/index?'))).toHaveLength(100);
    expect(fetchFn.mock.calls.some(call => String(call[0]).endsWith('/space/demo/download/43'))).toBe(true);
  });
  it('expires cached indexes after a short TTL', async () => {
    const { provider, ctx, fetchFn } = setup();
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      await provider.download(ctx, ref);
      now.mockReturnValue(62_000);
      await provider.download(ctx, ref);
      expect(fetchFn.mock.calls.filter(call => String(call[0]).includes('/index?'))).toHaveLength(200); // two full scans of locations 1–100: the first entry expired
    } finally { now.mockRestore(); }
  });
  it('accepts a project-name match when the location name is unavailable', async () => {
    const { provider, ctx } = setup({ records: [{ ...record, locationName: 'Other' }] });
    expect(new TextDecoder().decode(await provider.download(ctx, ref))).toBe('IFC');
  });
  it('honors download permission and rejects ambiguous or missing matches', async () => {
    for (const [records, message] of [ [[{ ...record, allowDownload: false }], 'does not allow'],
      [[record, record], 'found 2'], [[{ ...record, versionNumber: 'other' }], 'found 0'] ] as const) {
      const { provider, ctx } = setup({ records: [...records] });
      await expect(provider.download(ctx, ref)).rejects.toThrow(message);
    }
  });
  it('scopes the match to the requested project when two projects share a document number', async () => {
    const other = { ...record, versionId: 99, projectId: 2, projectName: 'Phased' };
    const { provider, ctx, fetchFn } = setup({ records: [other, record] });
    expect(new TextDecoder().decode(await provider.download(ctx, ref))).toBe('IFC');
    expect(fetchFn.mock.calls.some(call => String(call[0]).endsWith('/space/demo/download/42'))).toBe(true);
    expect(fetchFn.mock.calls.some(call => String(call[0]).endsWith('/download/99'))).toBe(false);
  });
  it('never prefers a location by name: a same-named project elsewhere makes the match ambiguous and refused', async () => {
    // The public location name is not trusted to pick between candidates: the
    // web-app name of the right location can differ, so a preference could pick
    // a lookalike. Two candidates mean refusal, with no download.
    const shadow = { ...record, versionId: 77, locationId: 2, locationName: 'Elsewhere' };
    const real = { ...record, locationId: 3 };
    const { provider, ctx, fetchFn } = setup({ byLocation: { 2: [shadow], 3: [real] } });
    await expect(provider.download(ctx, ref)).rejects.toThrow('cannot tell these documents apart');
    expect(fetchFn.mock.calls.some(call => /\/space\/demo\/download\//.test(String(call[0])))).toBe(false);
    // The reviewer's case: the right location carries a different web-app name,
    // another carries the public name; still refused, never the other's model.
    const renamed = setup({ byLocation: { 2: [{ ...record, versionId: 77 }], 3: [{ ...record, locationId: 3, locationName: 'Renamed' }] } });
    await expect(renamed.provider.download(renamed.ctx, ref)).rejects.toThrow('cannot tell these documents apart');
  });
  it('refuses when a location index is incomplete (an unreadable record could hide a duplicate)', async () => {
    const { provider, ctx, fetchFn } = setup();
    fetchFn.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('project-structure')) return json(structure);
      if (url.includes('/documents?')) return json([document]);
      if (url.endsWith('/download')) return json('No download URL available for this document', 404);
      if (url.includes('/index?')) return json({ records: url.endsWith('=2') ? [record] : [], incomplete: url.endsWith('=5') });
      throw new Error(`Unexpected fake route: ${url}`);
    });
    await expect(provider.download(ctx, ref)).rejects.toThrow('could not be read completely');
    expect(fetchFn.mock.calls.some(call => /\/space\/demo\/download\//.test(String(call[0])))).toBe(false);
  });
  it('refuses when two same-named locations each hold a same-named project with the same document', async () => {
    const first = { ...record, versionId: 55, locationId: 2 };
    const second = { ...record, versionId: 56, locationId: 3 };
    const { provider, ctx, fetchFn } = setup({ byLocation: { 2: [first], 3: [second] } });
    await expect(provider.download(ctx, ref)).rejects.toThrow('cannot tell these documents apart');
    expect(fetchFn.mock.calls.some(call => /\/space\/demo\/download\//.test(String(call[0])))).toBe(false);
  });
  it('matches a phase-attached document (no project on the web-app record) through the project phase names', async () => {
    const phaseRecord = { ...record, projectId: null, projectName: null, projectPhaseName: 'Design' };
    const { provider, ctx } = setup({ records: [phaseRecord] });
    const phasedRef = { projectId: 'phased', containerId: 'phase', fileId: 'd' };
    expect(new TextDecoder().decode(await provider.download(ctx, phasedRef))).toBe('IFC');
    // The same phase name under another project's record must not match.
    const foreign = setup({ records: [{ ...phaseRecord, projectPhaseName: 'Unknown phase' }] });
    await expect(foreign.provider.download(foreign.ctx, phasedRef)).rejects.toThrow();
  });
  it('refuses a historical revision outright: the web-app index only knows current versions', async () => {
    // Another project's document whose CURRENT version equals the requested historical one.
    const lookalike = { ...record, versionId: 91, projectName: 'Project' };
    const { provider, ctx, fetchFn } = setup({ records: [lookalike],
      versions: [version, { ...version, documentVersionId: 'old', versionNumber: '1' }] });
    const historical = { projectId: 'p', containerId: 'root', fileId: 'd', revisionId: 'old' };
    await expect(provider.download(ctx, historical)).rejects.toThrow('cannot download older versions');
    expect(fetchFn.mock.calls.some(call => String(call[0]).includes('/index?'))).toBe(false);
    expect(fetchFn.mock.calls.some(call => /\/space\/demo\/download\//.test(String(call[0])))).toBe(false);
  });
  it('scans past location 10 while documents keep appearing, so a project in location 11 is a candidate too', async () => {
    // The reviewer's case: the requested project lives in location 11, a lookalike in 2.
    const lookalike = { ...record, versionId: 77 };
    const real = { ...record, locationId: 11 };
    const { provider, ctx, fetchFn } = setup({ byLocation: { 2: [lookalike], 11: [real] } });
    await expect(provider.download(ctx, ref)).rejects.toThrow('cannot tell these documents apart');
    expect(fetchFn.mock.calls.some(call => String(call[0]).endsWith('locationId=11'))).toBe(true);
    // Only location 11 holds it, after ten empty ids: still found and downloaded.
    const beyond = setup({ byLocation: { 11: [{ ...record, locationId: 11 }] } });
    expect(new TextDecoder().decode(await beyond.provider.download(beyond.ctx, ref))).toBe('IFC');
  });
  it('reads every location id up to the bound; past it a document is only ever "not found", never mistaken', async () => {
    const { provider, ctx, fetchFn } = setup({ everyLocation: true });
    await expect(provider.download(ctx, ref)).rejects.toThrow('found 0');
    expect(fetchFn.mock.calls.filter(call => String(call[0]).includes('/index?'))).toHaveLength(100);
  });
  it('refuses the fallback when another accessible project shares the project name (no lookalike can be excluded)', async () => {
    const twin = { locations: [...structure.locations, { locationId: 'loc2', name: 'Other', projects: [
      { projectId: 'p2', name: 'Project', projectPhases: [] },
    ] }] };
    const { provider, ctx, fetchFn } = setup({ structure: twin });
    await expect(provider.download(ctx, ref)).rejects.toThrow('2 accessible projects are named "Project"');
    expect(fetchFn.mock.calls.some(call => String(call[0]).includes('/index?'))).toBe(false);
  });
  it('ignores phase-only rows whose phase name another project also uses', async () => {
    const sharedPhase = { locations: [{ ...structure.locations[0]!, projects: [...structure.locations[0]!.projects,
      { projectId: 'p3', name: 'Third', projectPhases: [{ projectPhaseId: 'x', name: 'Design' }] }] }] };
    const phaseRecord = { ...record, projectId: null, projectName: null, projectPhaseName: 'Design' };
    const { provider, ctx, fetchFn } = setup({ structure: sharedPhase, records: [phaseRecord] });
    await expect(provider.download(ctx, { projectId: 'phased', containerId: 'phase', fileId: 'd' })).rejects.toThrow();
    expect(fetchFn.mock.calls.some(call => /\/space\/demo\/download\//.test(String(call[0])))).toBe(false);
  });
  it('surfaces a 401 from an index as re-authentication, never as an empty location', async () => {
    const { provider, ctx, fetchFn } = setup({ indexStatus: { 4: 401 } });
    const failure = await provider.download(ctx, ref).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(BimcollabHttpError);
    expect((failure as BimcollabHttpError).reauthenticationRequired).toBe(true);
    expect(fetchFn.mock.calls.some(call => /\/space\/demo\/download\//.test(String(call[0])))).toBe(false);
  });
  it('searches the project level, then every phase, with each hit carrying its real container', async () => {
    const { provider, ctx, fetchFn } = setup();
    const first = await provider.searchFiles(ctx, 'phased', 'model');
    expect(String(fetchFn.mock.calls.at(-1)?.[0])).toContain('/projects/phased/documents?');
    expect(first.items[0]?.containerId).toBe('root');
    expect(first.cursor).toBe('1:0');
    const second = await provider.searchFiles(ctx, 'phased', 'model', undefined, { cursor: first.cursor });
    expect(String(fetchFn.mock.calls.at(-1)?.[0])).toContain('/project-phases/phase/documents?');
    expect(String(fetchFn.mock.calls.at(-1)?.[0])).toContain('searchText=model');
    expect(second.items[0]?.containerId).toBe('phase');
    expect(second.cursor).toBeUndefined();
    await expect(provider.searchFiles(ctx, 'phased', 'model', undefined, { cursor: '9:0' })).rejects.toThrow('cursor');
  });
  it('treats an inaccessible location index as empty, but aborts on any other index failure', async () => {
    const forbidden = setup({ indexStatus: { 7: 403, 9: 404 } });
    expect(new TextDecoder().decode(await forbidden.provider.download(forbidden.ctx, ref))).toBe('IFC');
    const broken = setup({ indexStatus: { 7: 502 } });
    await expect(broken.provider.download(broken.ctx, ref)).rejects.toThrow(BimcollabHttpError);
    expect(broken.fetchFn.mock.calls.some(call => /\/space\/demo\/download\//.test(String(call[0])))).toBe(false);
  });
  it('explains an over-limit index 502 without reflecting upstream details (#15947)', async () => {
    const { provider, ctx, fetchFn } = setup();
    const baseImpl = fetchFn.getMockImplementation()!;
    fetchFn.mockImplementation(async (input, init) => {
      if (String(input).endsWith('locationId=3')) {
        return json({ error: 'upstream_error', detail: 'index_too_large: 6123 records exceed 5000 secret-token' }, 502);
      }
      return baseImpl(input, init);
    });
    const error = await provider.download(ctx, ref).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(BimcollabHttpError);
    expect((error as BimcollabHttpError).status).toBe(502);
    expect(String(error)).toContain('5,000-document limit');
    expect(String(error)).not.toContain('secret-token');
    expect(String(error)).not.toContain('6123');
  });
  it('preserves status-bearing BimcollabHttpError when a 404 or 502 body read fails, while rethrowing aborts (#15947)', async () => {
    const { provider, ctx, fetchFn } = setup();
    // Settle the EU region first so a 404 does not retry UK.
    await provider.listProjects(ctx);
    for (const status of [404, 502] as const) {
      const brokenBody = new ReadableStream<Uint8Array>({
        start(controller) { controller.error(new TypeError('stream truncated')); },
      });
      fetchFn.mockResolvedValueOnce(new Response(brokenBody, { status }));
      const error = await provider.listProjects(ctx).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(BimcollabHttpError);
      expect((error as BimcollabHttpError).status).toBe(status);
    }
    const abortedBody = new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new DOMException('aborted', 'AbortError')); },
    });
    fetchFn.mockResolvedValueOnce(new Response(abortedBody, { status: 502 }));
    await expect(provider.listProjects(ctx)).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('refuses (never guesses) when two projects have a same-named phase holding the same document number', async () => {
    const phaseRecord = { ...record, projectId: null, projectName: null, projectPhaseName: 'Design' };
    const { provider, ctx, fetchFn } = setup({ records: [phaseRecord, { ...phaseRecord, versionId: 66 }] });
    const phasedRef = { projectId: 'phased', containerId: 'phase', fileId: 'd' };
    await expect(provider.download(ctx, phasedRef)).rejects.toThrow('cannot tell these documents apart');
    expect(fetchFn.mock.calls.some(call => /\/space\/demo\/download\//.test(String(call[0])))).toBe(false);
  });
  it('skips a same-named location that does not hold the project (two "Default" locations)', async () => {
    const first = { ...record, versionId: 55, projectName: 'Another project' };
    const { provider, ctx, fetchFn } = setup({ byLocation: { 2: [first], 3: [{ ...record, locationId: 3 }] } });
    expect(new TextDecoder().decode(await provider.download(ctx, ref))).toBe('IFC');
    expect(fetchFn.mock.calls.some(call => String(call[0]).endsWith('/space/demo/download/42'))).toBe(true);
    expect(fetchFn.mock.calls.some(call => String(call[0]).endsWith('/download/55'))).toBe(false);
  });
  it('bounds location probing and refuses historical-version substitution', async () => {
    const empty = setup({ records: [] });
    await expect(empty.provider.download(empty.ctx, ref)).rejects.toThrow('any readable location');
    expect(empty.fetchFn.mock.calls.filter(call => String(call[0]).includes('/index?'))).toHaveLength(100);
    const old = setup();
    await expect(old.provider.download(old.ctx, { ...ref, revisionId: 'unknown-old' })).rejects.toThrow(/version number|older versions/);
  });
  it('can disable the legacy fallback and does not fallback on unrelated 404', async () => {
    const disabled = setup({ fallback: false });
    await expect(disabled.provider.download(disabled.ctx, ref)).rejects.toThrow(BimcollabHttpError);
    expect(disabled.fetchFn.mock.calls).toHaveLength(1);
    const unrelated = setup();
    unrelated.fetchFn.mockResolvedValueOnce(json('Not found', 404));
    await expect(unrelated.provider.download(unrelated.ctx, ref)).rejects.toThrow(BimcollabHttpError);
    // The second call only settles the region of a space not asked about before.
    expect(unrelated.fetchFn.mock.calls.map(call => String(call[0]))).toEqual([
      `/api/bimcollab/docs/${guid}/documents/d/download`, `/api/bimcollab/docs/${guid}/project-structure`]);
  });
  it.each([401, 403])('maps status %i without reflecting tokens or upstream bodies', async status => {
    const { provider, ctx, fetchFn } = setup();
    fetchFn.mockImplementation(async () => json('secret-token', status));
    const error = await provider.listProjects(ctx).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(BimcollabHttpError);
    expect(String(error)).toContain(status === 401 ? 'sign in again' : 'no document access in this space');
    expect(String(error)).not.toContain('secret-token');
    expect((error as BimcollabHttpError).reauthenticationRequired).toBe(status === 401);
  });
  it('aborts before requesting credentials and forwards the signal at every hop', async () => {
    const { provider, ctx, fetchFn } = setup();
    const controller = new AbortController(); controller.abort();
    await expect(provider.download(ctx, ref, { signal: controller.signal })).rejects.toThrow();
    expect(fetchFn).not.toHaveBeenCalled();
    const signal = new AbortController().signal;
    await provider.download(ctx, ref, { signal });
    expect(fetchFn.mock.calls.every(call => call[1]?.signal === signal)).toBe(true);
  });
  it('supports Node public API access using an injected direct transport', async () => {
    const { ctx } = setup();
    const fetchFn = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe(`https://api.eu.bimcollab.com/spaces/${guid}/documents/v1/project-structure`);
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer secret-token');
      return json(structure);
    });
    const provider = new BimcollabProvider({ session, transport: new DirectBimcollabTransport(fetchFn) });
    expect((await provider.listProjects(ctx)).items).toHaveLength(2);
  });
  it('extracts space claims and validates space host labels', () => {
    const jwt = (value: unknown) => `header.${btoa(JSON.stringify(value)).replace(/=/g, '')}.signature`;
    expect(spaceIdFromAccessToken(jwt({ spaceGuid: guid.toUpperCase() }))).toBe(guid);
    expect(spaceIdFromAccessToken(jwt({ otherSpace: [guid] }))).toBe(guid);
    expect(spaceIdFromAccessToken('malformed')).toBe('');
    expect(spaceIdFromAccessToken('header.%%%.sig')).toBe('');
    expect(spaceIdFromAccessToken(jwt({ spaceGuid: 'not-a-guid' }))).toBe('');
    expect(spaceLabelFromServerUrl('https://demo.bimcollab.com/bcf')).toBe('demo');
    for (const url of ['https://bimcollab.com/bcf', 'https://demo.bimcollab.com.evil/bcf', 'http://demo.bimcollab.com', 'invalid']) {
      expect(spaceLabelFromServerUrl(url)).toBe('');
    }
  });
});

type Reply = (region: 'eu' | 'uk', path: string) => Response | Promise<Response>;
const relayRoute = new RegExp(`^/api/bimcollab/docs/(uk/)?${guid}/(.+)$`);
const directRoute = new RegExp(`^https://api\\.(eu|uk)\\.bimcollab\\.com/spaces/${guid}/documents/v1/(.+)$`);

describe.each([
  { name: 'relay', connect: (fetchFn: typeof fetch) => new RelayBimcollabTransport('/api/bimcollab', fetchFn),
    locate: (url: string) => { const match = relayRoute.exec(url); return match && [match[1] ? 'uk' : 'eu', match[2]]; } },
  { name: 'direct', connect: (fetchFn: typeof fetch) => new DirectBimcollabTransport(fetchFn),
    locate: (url: string) => { const match = directRoute.exec(url); return match && [match[1], match[2]]; } },
])('BIMcollab region of a space ($name transport)', ({ connect, locate }) => {
  function space(reply: Reply) {
    const { ctx } = setup();
    const calls: string[] = [];
    const fetchFn = (async (input, init) => {
      const route = locate(String(input));
      if (!route) throw new Error(`Not one of the two Documents hosts: ${String(input)}`);
      const [region, path] = route as ['eu' | 'uk', string];
      calls.push(`${region} ${path}`);
      const aborted = new Promise<never>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
      return Promise.race([reply(region, path), aborted]);
    }) as typeof fetch;
    return { ctx, calls, provider: new BimcollabProvider({ session, transport: connect(fetchFn) }) };
  }
  const missing = () => json('Not found', 404);
  const serve = (path: string) => json(path === 'project-structure' ? structure : [document]);

  it('stays on EU when EU has the space, also after a later 404', async () => {
    let gone = false;
    const { provider, ctx, calls } = space((_region, path) => gone ? missing() : serve(path));
    expect((await provider.listProjects(ctx)).items).toHaveLength(2);
    gone = true;
    await expect(provider.listProjects(ctx)).rejects.toMatchObject({ status: 404 });
    await expect(provider.listRevisions(ctx, ref)).rejects.toMatchObject({ status: 404 });
    expect(calls).toEqual(['eu project-structure', 'eu project-structure', 'eu documents/d/document-versions']);
  });
  it('asks UK once after a 404 from EU and keeps using UK', async () => {
    const { provider, ctx, calls } = space((region, path) => region === 'uk' ? serve(path) : missing());
    expect((await provider.listProjects(ctx)).items).toHaveLength(2);
    await provider.listProjects(ctx);
    expect((await provider.listFiles(ctx, 'p', 'root')).items).toHaveLength(1);
    expect(calls).toEqual(['eu project-structure', 'uk project-structure', 'uk project-structure',
      'uk projects/p/documents?limit=100&offset=0']);
  });
  it('reports a 404 when neither region has the space', async () => {
    const { provider, ctx, calls } = space(missing);
    await expect(provider.listProjects(ctx)).rejects.toMatchObject({ name: 'BimcollabHttpError', status: 404 });
    expect(calls).toEqual(['eu project-structure', 'uk project-structure']);
  });
  it.each([401, 500, 502, 503])('never asks UK after a %i from EU', async status => {
    const { provider, ctx, calls } = space(() => json('no', status));
    await expect(provider.listProjects(ctx)).rejects.toMatchObject({ status });
    await expect(provider.listFiles(ctx, 'p', 'root')).rejects.toMatchObject({ status });
    expect(calls).toEqual(['eu project-structure', 'eu projects/p/documents?limit=100&offset=0']);
  });
  it('never asks UK after a network failure', async () => {
    const { provider, ctx, calls } = space(() => { throw new TypeError('fetch failed'); });
    await expect(provider.listProjects(ctx)).rejects.toThrow('fetch failed');
    expect(calls).toEqual(['eu project-structure']);
  });
  it("passes on UK's refusal, and does not remember a region that never answered", async () => {
    let status = 403;
    const { provider, ctx, calls } = space((region, path) => region === 'eu' ? missing() : status === 200 ? serve(path) : json('no', status));
    await expect(provider.listProjects(ctx)).rejects.toMatchObject({ status: 403 });
    status = 200;
    expect((await provider.listProjects(ctx)).items).toHaveLength(2);
    expect(calls).toEqual(['eu project-structure', 'uk project-structure', 'eu project-structure', 'uk project-structure']);
  });
  it('does not take a missing document for a missing space when a document is asked for first', async () => {
    const deleted = space((_region, path) => path === 'project-structure' ? serve(path) : missing());
    await expect(deleted.provider.listRevisions(deleted.ctx, ref)).rejects.toMatchObject({ status: 404 });
    expect(deleted.calls).toEqual(['eu documents/d/document-versions', 'eu project-structure']);

    const uk = space((region, path) => region === 'eu' ? missing() : path === 'project-structure' ? serve(path) : json([version]));
    expect((await uk.provider.listRevisions(uk.ctx, ref)).items).toHaveLength(1);
    expect(uk.calls).toEqual(['eu documents/d/document-versions', 'eu project-structure', 'uk project-structure',
      'uk documents/d/document-versions']);
  });
  it('asks UK after a 403 from EU and switches when UK has the space', async () => {
    const { provider, ctx, calls } = space((region, path) => region === 'uk' ? serve(path) : json('', 403));
    expect((await provider.listProjects(ctx)).items).toHaveLength(2);
    expect((await provider.listFiles(ctx, 'p', 'root')).items).toHaveLength(1);
    expect(calls).toEqual(['eu project-structure', 'uk project-structure', 'uk projects/p/documents?limit=100&offset=0']);

    const documentFirst = space((region, path) => region === 'uk' ? serve(path) : json('', 403));
    expect((await documentFirst.provider.listFiles(documentFirst.ctx, 'p', 'root')).items).toHaveLength(1);
    expect(documentFirst.calls.at(-1)).toBe('uk projects/p/documents?limit=100&offset=0');
  });
  it.each([401, 403, 404, 500, 0])('shows an EU user without access the EU 403 and asks UK only once (UK answers %i)', async ukStatus => {
    const { provider, ctx, calls } = space((region) => {
      if (region === 'eu') return json('', 403);
      if (ukStatus === 0) throw new TypeError('fetch failed');
      return json('', ukStatus);
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(provider.listProjects(ctx)).rejects.toMatchObject({ status: 403, reauthenticationRequired: false,
        message: 'BIMcollab: no document access in this space.' });
      await expect(provider.listFiles(ctx, 'p', 'root')).rejects.toMatchObject({ status: 403 });
    }
    expect(calls.filter(call => call.startsWith('uk'))).toEqual(['uk project-structure']);
  });
  it('does not ask UK when EU refuses one document of a space it serves', async () => {
    const { provider, ctx, calls } = space((_region, path) => path === 'project-structure' ? serve(path) : json('', 403));
    await expect(provider.listRevisions(ctx, ref)).rejects.toMatchObject({ status: 403 });
    await expect(provider.listRevisions(ctx, ref)).rejects.toMatchObject({ status: 403 });
    expect(calls).toEqual(['eu documents/d/document-versions', 'eu project-structure', 'eu documents/d/document-versions']);
  });
  it.each([401, 500])('shows the 404 of a document, not the %i of the space check after it', async status => {
    const { provider, ctx, calls } = space((_region, path) => path === 'project-structure' ? json('', status) : missing());
    await expect(provider.listRevisions(ctx, ref)).rejects.toMatchObject({ status: 404 });
    expect(calls).toEqual(['eu documents/d/document-versions', 'eu project-structure']);
  });
  it.each([403, 404])('asks UK once for parallel first requests (EU answers %i)', async status => {
    const found = space((region, path) => region === 'uk' ? serve(path) : json('', status));
    const pages = await Promise.all([1, 2, 3].map(() => found.provider.listProjects(found.ctx)));
    expect(pages.map(page => page.items.length)).toEqual([2, 2, 2]);
    expect(found.calls.filter(call => call.startsWith('uk'))).toEqual(['uk project-structure']);

    const nowhere = space(() => json('', status));
    const results = await Promise.allSettled([1, 2, 3].map(() => nowhere.provider.listProjects(nowhere.ctx)));
    expect(results.map(result => result.status === 'rejected' && result.reason.status)).toEqual([status, status, status]);
    expect(nowhere.calls.filter(call => call.startsWith('uk'))).toEqual(['uk project-structure']);
  });
  it('lets one caller abort without cancelling the shared UK question', async () => {
    let answer = () => {};
    const waiting = new Promise<void>(resolve => { answer = resolve; });
    const { provider, ctx, calls } = space(async (region, path) => {
      if (region === 'eu') return missing();
      await waiting;
      return serve(path);
    });
    const first = new AbortController();
    const aborted = provider.listProjects(ctx, { signal: first.signal });
    const other = provider.listProjects(ctx);
    await vi.waitFor(() => expect(calls).toContain('uk project-structure'));
    first.abort(new Error('closed the dialog'));
    await expect(aborted).rejects.toThrow('closed the dialog');
    answer();
    expect((await other).items).toHaveLength(2);
    expect(calls.filter(call => call.startsWith('uk'))).toEqual(['uk project-structure']);
  });
  it('reports an abort during the space check as an abort, not as the 404 before it', async () => {
    const controller = new AbortController();
    const { provider, ctx } = space((_region, path) => {
      if (path !== 'project-structure') return missing();
      controller.abort(new Error('closed the dialog'));
      return new Promise<Response>(() => {});
    });
    await expect(provider.listRevisions(ctx, ref, { signal: controller.signal })).rejects.toThrow('closed the dialog');
  });
});

describe('DirectBimcollabTransport origin', () => {
  it('pins either Documents host and refuses any other', async () => {
    const { ctx } = setup();
    const urls: string[] = [];
    const fetchFn = (async (input) => { urls.push(String(input)); return json('Not found', 404); }) as typeof fetch;
    for (const origin of ['https://api.eu.bimcollab.com', 'https://api.uk.bimcollab.com/']) {
      const provider = new BimcollabProvider({ session, transport: new DirectBimcollabTransport(fetchFn, origin) });
      await expect(provider.listProjects(ctx)).rejects.toMatchObject({ status: 404 });
    }
    expect(urls).toEqual(['eu', 'uk'].map(region => `https://api.${region}.bimcollab.com/spaces/${guid}/documents/v1/project-structure`));
    for (const origin of ['http://api.eu.bimcollab.com', 'https://api.us.bimcollab.com', 'https://demo.bimcollab.com', 'https://api.uk.bimcollab.com:8443',
      'https://api.uk.bimcollab.com.evil.test', 'https://evil.test/api.uk.bimcollab.com', '']) {
      expect(() => new DirectBimcollabTransport(fetchFn, origin), origin).toThrow();
    }
  });
});
