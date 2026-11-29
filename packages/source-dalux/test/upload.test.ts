/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import type { SourceFileRef, UploadResult } from '@ifc-lite/plugin-api';

import { DaluxBuildProvider } from '../src/provider.js';
import { DALUX_MANIFEST } from '../src/manifest.js';
import { fileAreaContainerId, folderContainerId, LATEST_REVISION } from '../src/mapping.js';
import {
  contentDisposition,
  daluxFileTypeFor,
  uploadToDalux,
  DaluxUploadError,
  DALUX_DEFAULT_PART_BYTES,
} from '../src/upload.js';
import {
  createDaluxApiMock,
  createDaluxMockContext,
  DALUX_MOCK_BASE_URL,
  type DaluxMockWorld,
} from './dalux-api-mock.js';

const WORLD: DaluxMockWorld = {
  projects: [
    {
      projectId: 'p1',
      projectName: 'Project',
      fileAreas: [
        {
          fileAreaId: 'fa-files',
          fileAreaName: 'Files',
          fileAreaType: 'files',
          folders: [
            { folderId: 'fld-ifc', folderName: 'IFC' },
            { folderId: 'fld-other', folderName: 'Other' },
            { folderId: 'fld-strict', folderName: 'Strict', requiredProperties: ['Discipline'] },
          ],
          files: [
            {
              fileId: 'file-a',
              fileName: 'a.ifc',
              folderId: 'fld-ifc',
              fileRevisionId: 'rev-1',
              fileType: 'model',
              content: 'A-ONE',
              properties: [{ key: 'discipline', name: 'Discipline', values: [{ text: 'ARC' }] }],
            },
            { fileId: 'file-root', fileName: 'root.txt', fileRevisionId: 'rev-r', fileType: 'document', content: 'R' },
            { fileId: 'file-gone', fileName: 'gone.ifc', folderId: 'fld-ifc', deleted: true, content: 'X' },
          ],
        },
        {
          fileAreaId: 'fa-pub',
          fileAreaName: 'Published',
          fileAreaType: 'published',
          folders: [{ folderId: 'fld-pub', folderName: 'Pub' }],
          files: [{ fileId: 'file-pub', fileName: 'p.ifc', fileRevisionId: 'rev-p', fileType: 'model', content: 'P' }],
        },
        {
          fileAreaId: 'fa-shared',
          fileAreaName: 'Shared',
          fileAreaType: 'shared',
          folders: [{ folderId: 'fld-shared', folderName: 'Shared IFC' }],
          files: [{ fileId: 'file-shared', fileName: 's.ifc', fileRevisionId: 'rev-s', fileType: 'model', content: 'S' }],
        },
      ],
    },
  ],
};

interface Call {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
  readonly body: unknown;
}

function setup(fetchWorld: DaluxMockWorld = WORLD) {
  const inner = createDaluxApiMock(fetchWorld, { pageSize: 100 });
  const calls: Call[] = [];
  const recording = ((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      method: (init?.method ?? 'GET').toUpperCase(),
      path: new URL(input.toString()).pathname.replace('/service/api', ''),
      headers: new Headers(init?.headers),
      body: init?.body,
    });
    return inner(input, init);
  }) as typeof fetch;
  const ctx = createDaluxMockContext(recording);
  const provider = new DaluxBuildProvider();
  const posts = () => calls.filter((call) => call.method === 'POST');
  return { calls, ctx, provider, posts, fetchImpl: inner };
}

const bytesOf = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const textOf = async (provider: DaluxBuildProvider, ctx: ReturnType<typeof setup>['ctx'], ref: SourceFileRef) =>
  new TextDecoder().decode(await provider.download(ctx, ref));

function ok(result: UploadResult) {
  if (!result.ok) throw new Error(`expected success, got conflict ${JSON.stringify(result.conflict)}`);
  if (!result.revision) throw new Error('expected an identified uploaded revision');
  return { ...result, revision: result.revision };
}

async function expectDestinationRefused(result: Promise<UploadResult>, reason: RegExp) {
  await expect(result).resolves.toEqual({
    ok: false,
    conflict: { kind: 'destination-refused', reason: expect.stringMatching(reason) },
  });
}

const FILE_A: SourceFileRef = {
  projectId: 'p1',
  containerId: folderContainerId('fa-files', 'fld-ifc'),
  fileId: 'file-a',
};

describe('Dalux write-back', () => {
  it('declares all three modes and implements uploadFile', () => {
    expect(DALUX_MANIFEST.capabilities?.writeBack).toEqual(['new-version', 'new-file', 'new-location']);
    expect(typeof new DaluxBuildProvider().uploadFile).toBe('function');
  });

  it('new-version: slot, one part, finalize with fileId, and the file now serves the new bytes', async () => {
    const { ctx, provider, posts } = setup();
    const result = ok(
      await provider.uploadFile(ctx, { mode: 'new-version', ref: FILE_A, baseRevisionId: 'rev-1' }, bytesOf('A-TWO')),
    );

    expect(result.file.id).toBe('file-a');
    expect(result.file.name).toBe('a.ifc');
    expect(result.revision.id).not.toBe('rev-1');
    expect(result.file.currentRevisionId).toBe(result.revision.id);

    const [slot, part, finalize] = posts();
    expect(slot.path).toBe('/1.0/projects/p1/file_areas/fa-files/upload');
    expect(part.path).toMatch(/^\/1\.0\/projects\/p1\/file_areas\/fa-files\/upload\/upload-\d+$/);
    expect(part.headers.get('content-range')).toBe('bytes 0-4/5');
    expect(part.headers.get('content-type')).toBe('application/octet-stream');
    expect(part.headers.get('x-api-key')).toBe('conformance-key');
    expect(finalize.path).toMatch(/^\/2\.0\/projects\/p1\/file_areas\/fa-files\/upload\/upload-\d+\/finalize$/);
    const meta = JSON.parse(String(finalize.body));
    expect(meta).toMatchObject({ fileName: 'a.ifc', fileType: 'model', fileId: 'file-a' });
    expect(meta.folderId).toBeUndefined();
    // The existing properties ride along so required-property folders accept the revision.
    expect(meta.properties).toEqual([{ key: 'discipline', name: 'Discipline', values: [{ text: 'ARC' }] }]);

    expect(await textOf(provider, ctx, { ...FILE_A, revisionId: result.revision.id })).toBe('A-TWO');
  });

  // #9526 review: binary uploads and superseded revisions must round-trip.
  it('preserves arbitrary binary bytes and the revision replaced by an upload (#9526)', async () => {
    const { ctx, provider } = setup();
    const bytes = new Uint8Array([0, 255, 128, 195, 40, 13, 10]);
    const result = ok(await provider.uploadFile(ctx, { mode: 'new-version', ref: FILE_A }, bytes.buffer));
    expect(new Uint8Array(await provider.download(ctx, { ...FILE_A, revisionId: result.revision.id }))).toEqual(bytes);
    expect(new Uint8Array(await provider.download(ctx, { ...FILE_A, revisionId: undefined }))).toEqual(bytes);
    expect(await textOf(provider, ctx, { ...FILE_A, revisionId: 'rev-1' })).toBe('A-ONE');
    const third = ok(await provider.uploadFile(ctx, { mode: 'new-version', ref: FILE_A }, bytesOf('THIRD')));
    expect(third.revision.id).not.toBe(result.revision.id);
    expect(await textOf(provider, ctx, { ...FILE_A, revisionId: undefined })).toBe('THIRD');
    expect(new Uint8Array(await provider.download(ctx, { ...FILE_A, revisionId: result.revision.id }))).toEqual(bytes);
  });

  it('keeps concurrent upload slots and their finalized identities distinct (#9526)', async () => {
    const { ctx, provider, posts } = setup();
    const target = (name: string) => ({ mode: 'new-file' as const, projectId: FILE_A.projectId, containerId: FILE_A.containerId, fileName: name });
    const [one, two] = await Promise.all([
      provider.uploadFile(ctx, target('one.ifc'), bytesOf('ONE')),
      provider.uploadFile(ctx, target('two.ifc'), bytesOf('TWO')),
    ]);
    const a = ok(one), b = ok(two);
    const requests = posts();
    const firstFinalize = requests.findIndex(call => call.path.endsWith('/finalize'));
    expect(requests.slice(0, firstFinalize).filter(call => call.path.endsWith('/upload'))).toHaveLength(2);
    expect(a.file.id).not.toBe(b.file.id);
    expect(a.revision.id).not.toBe(b.revision.id);
    expect(await textOf(provider, ctx, { ...FILE_A, fileId: a.file.id, revisionId: a.revision.id })).toBe('ONE');
    expect(await textOf(provider, ctx, { ...FILE_A, fileId: b.file.id, revisionId: b.revision.id })).toBe('TWO');
  });

  it('new-version without a base revision skips the stale check', async () => {
    const { ctx, provider } = setup();
    ok(await provider.uploadFile(ctx, { mode: 'new-version', ref: FILE_A }, bytesOf('X')));
  });

  it('new-version: a stale base is a conflict and nothing is posted', async () => {
    const { ctx, provider, posts } = setup();
    const result = await provider.uploadFile(
      ctx,
      { mode: 'new-version', ref: FILE_A, baseRevisionId: 'rev-OLD' },
      bytesOf('X'),
    );
    expect(result).toEqual({ ok: false, conflict: { kind: 'stale-base', currentRevisionId: 'rev-1' } });
    expect(posts()).toHaveLength(0);
  });

  it('new-version rejects with DaluxUploadError for a deleted file before posting (#11632)', async () => {
    const { ctx, provider, posts } = setup();
    const result = provider.uploadFile(
      ctx,
      { mode: 'new-version', ref: { ...FILE_A, fileId: 'file-gone' } },
      bytesOf('X'),
    );
    await expect(result).rejects.toBeInstanceOf(DaluxUploadError);
    await expect(result).rejects.toThrow(/deleted; save it as a new file/);
    expect(posts()).toHaveLength(0);
  });

  it('new-file: creates the file in the folder via folderId, with fileType from the extension', async () => {
    const { ctx, provider, posts } = setup();
    const container = folderContainerId('fa-files', 'fld-ifc');
    const result = ok(
      await provider.uploadFile(
        ctx,
        { mode: 'new-file', projectId: 'p1', containerId: container, fileName: 'a-edited.ifc' },
        bytesOf('NEW-BYTES'),
      ),
    );

    expect(result.file.name).toBe('a-edited.ifc');
    expect(result.file.containerId).toBe(container);
    const meta = JSON.parse(String(posts().at(-1)?.body));
    expect(meta).toEqual({ fileName: 'a-edited.ifc', fileType: 'model', folderId: 'fld-ifc' });
    expect(
      await textOf(provider, ctx, {
        projectId: 'p1',
        containerId: container,
        fileId: result.file.id,
        revisionId: result.revision.id,
      }),
    ).toBe('NEW-BYTES');
  });

  it('refuses a file area root as a destination until it is verified live, before posting (#9522)', async () => {
    const { ctx, provider, calls } = setup();
    for (const mode of ['new-file', 'new-location'] as const) {
      for (const area of ['fa-files', 'fa-pub', 'fa-shared']) {
        const result = provider.uploadFile(
          ctx,
          { mode, projectId: 'p1', containerId: fileAreaContainerId(area), fileName: 'moved.ifc' },
          bytesOf('M'),
        );
        await expectDestinationRefused(result, /file area's root is not supported yet/);
      }
    }
    expect(calls).toHaveLength(0);
  });

  it('does not report a raw Dalux user id as the new revision\'s author (#9522)', async () => {
    const { fetchImpl, provider } = setup();
    let authorId: unknown;
    const ctx = createDaluxMockContext(async (input, init) => {
      const response = await fetchImpl(input, init);
      if (!String(input).endsWith('/finalize')) return response;
      const payload = await response.json();
      authorId = payload.data.lastModifiedByUserId;
      return Response.json(payload, { status: response.status });
    });
    const result = ok(await provider.uploadFile(ctx, { mode: 'new-version', ref: FILE_A }, bytesOf('A-TWO')));
    expect(authorId).toBe('user-1');
    expect(result.revision.createdBy).toBeUndefined();
  });

  it.each([
    ['new-version', 'missing'],
    ['new-file', 'missing'],
    ['new-version', 'revision ID'],
    ['new-file', 'content hash'],
  ] as const)('%s uses only its own finalize response for revision identity (%s, #11651)', async (mode, identity) => {
    const { ctx, provider, fetchImpl, posts } = setup();
    const otherWriter = createDaluxMockContext(fetchImpl);
    const controller = new AbortController();
    const target = mode === 'new-version'
      ? { mode, ref: FILE_A, baseRevisionId: 'rev-1' } as const
      : { mode, projectId: FILE_A.projectId, containerId: FILE_A.containerId, fileName: 'new.ifc' } as const;
    let committed: { ref: SourceFileRef; revisionId: string } | undefined;
    let laterGets = 0;
    const fetch: typeof ctx.fetch = async (input, init) => {
      if (committed && (init?.method ?? 'GET') === 'GET') laterGets++;
      const response = await ctx.fetch(input, init);
      if (!String(input).endsWith('/finalize')) return response;
      const payload = await response.json() as { data: { fileId: string; fileRevisionId?: string; contentHash?: string } };
      const ref = { ...FILE_A, fileId: payload.data.fileId };
      const revisionId = payload.data.fileRevisionId;
      if (!revisionId) throw new Error('expected the fixture revision ID');
      committed = { ref, revisionId };
      // A second writer advances the exact same file before our finalize response arrives.
      await provider.uploadFile(otherWriter, { mode: 'new-version', ref, baseRevisionId: revisionId }, bytesOf('C'));
      controller.abort();
      if (identity !== 'revision ID') delete payload.data.fileRevisionId;
      if (identity === 'content hash') payload.data.contentHash = 'finalize-b-hash';
      if (identity === 'missing') delete payload.data.contentHash;
      return new Response(JSON.stringify(payload), { status: response.status, headers: response.headers });
    };

    const result = await provider.uploadFile({ ...ctx, fetch }, target, bytesOf('B'), { signal: controller.signal });
    if (!committed) throw new Error('expected the upload to finalize');
    const revisionId = identity === 'revision ID' ? committed.revisionId : 'finalize-b-hash';
    expect(result).toMatchObject({
      ok: true,
      file: {
        id: committed.ref.fileId,
        containerId: committed.ref.containerId,
        currentRevisionId: identity === 'missing' ? LATEST_REVISION : revisionId,
      },
      revision: identity === 'missing' ? null : { id: revisionId },
    });
    expect(laterGets).toBe(0);
    expect(posts()).toHaveLength(3);
    expect(await textOf(provider, otherWriter, { ...committed.ref, revisionId: committed.revisionId })).toBe('B');
    expect(await textOf(provider, otherWriter, committed.ref)).toBe('C');
    if (mode === 'new-version') expect(await textOf(provider, otherWriter, { ...FILE_A, revisionId: 'rev-1' })).toBe('A-ONE');
  });

  it('keeps the requested folder when the finalize response omits folderId (#9522)', async () => {
    const inner = createDaluxApiMock(WORLD, { pageSize: 100 });
    const stripping = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await inner(input, init);
      if (!input.toString().includes('/finalize')) return response;
      const json = (await response.json()) as { data: Record<string, unknown> };
      delete json.data.folderId;
      return new Response(JSON.stringify(json), { status: response.status, headers: response.headers });
    }) as typeof fetch;
    const ctx = createDaluxMockContext(stripping);
    const container = folderContainerId('fa-files', 'fld-other');
    const created = ok(
      await new DaluxBuildProvider().uploadFile(
        ctx,
        { mode: 'new-location', projectId: 'p1', containerId: container, fileName: 'moved.ifc' },
        bytesOf('M'),
      ),
    );
    expect(created.file.containerId).toBe(container);
    const revised = ok(
      await new DaluxBuildProvider().uploadFile(ctx, { mode: 'new-version', ref: FILE_A }, bytesOf('A-TWO')),
    );
    expect(revised.file.containerId).toBe(FILE_A.containerId);
  });

  it('marks file areas, and only file areas, as not accepting uploads (#9522)', async () => {
    const { ctx, provider } = setup();
    const areas = await provider.listContainers(ctx, 'p1');
    expect(areas.items.map((area) => area.acceptsUploads)).toEqual([false, false, false]);
    const folders = await provider.listContainers(ctx, 'p1', fileAreaContainerId('fa-files'));
    expect(folders.items.length).toBeGreaterThan(0);
    expect(folders.items.every((folder) => folder.acceptsUploads === undefined)).toBe(true);
  });

  it('name-exists: same name in the same folder (case-insensitive) conflicts and posts nothing', async () => {
    const { ctx, provider, posts } = setup();
    const result = await provider.uploadFile(
      ctx,
      {
        mode: 'new-file',
        projectId: 'p1',
        containerId: folderContainerId('fa-files', 'fld-ifc'),
        fileName: 'A.IFC',
      },
      bytesOf('X'),
    );
    expect(result).toEqual({ ok: false, conflict: { kind: 'name-exists', existingFileId: 'file-a' } });
    expect(posts()).toHaveLength(0);
  });

  it('the same name in another folder, or matching a deleted file, is not a conflict', async () => {
    const { ctx, provider } = setup();
    ok(
      await provider.uploadFile(
        ctx,
        { mode: 'new-location', projectId: 'p1', containerId: folderContainerId('fa-files', 'fld-other'), fileName: 'a.ifc' },
        bytesOf('X'),
      ),
    );
    ok(
      await provider.uploadFile(
        ctx,
        {
          mode: 'new-file',
          projectId: 'p1',
          containerId: folderContainerId('fa-files', 'fld-ifc'),
          fileName: 'gone.ifc',
        },
        bytesOf('X'),
      ),
    );
  });

  it.each([
    ['published', 'pub'],
    ['shared', 'shared'],
  ])('refuses new files and revisions in a %s file area before posting (#11632)', async (areaType, suffix) => {
    const { ctx, provider, posts } = setup();
    const containerId = folderContainerId(`fa-${suffix}`, `fld-${suffix}`);
    const reason = new RegExp(`${areaType} file area`);
    const created = provider.uploadFile(
      ctx,
      { mode: 'new-file', projectId: 'p1', containerId, fileName: 'x.ifc' },
      bytesOf('X'),
    );
    await expectDestinationRefused(created, reason);
    const revised = provider.uploadFile(
      ctx,
      { mode: 'new-version', ref: { projectId: 'p1', containerId, fileId: `file-${suffix}` } },
      bytesOf('X'),
    );
    await expectDestinationRefused(revised, reason);
    expect(posts()).toHaveLength(0);
  });

  it('refuses a folder with required properties before posting (#11632)', async () => {
    const { ctx, provider, posts } = setup();
    const result = provider.uploadFile(
      ctx,
      {
        mode: 'new-location',
        projectId: 'p1',
        containerId: folderContainerId('fa-files', 'fld-strict'),
        fileName: 'x.ifc',
      },
      bytesOf('X'),
    );
    await expectDestinationRefused(result, /requires file properties \(Discipline\)/);
    expect(posts()).toHaveLength(0);
  });

  it('proceeds when the property mapping lookup itself fails', async () => {
    const { ctx, provider } = setup();
    const real = ctx.fetch;
    const failingMappings = ((input: RequestInfo | URL, init?: RequestInit) =>
      input.toString().includes('/properties/1.0/mappings')
        ? Promise.resolve(new Response('nope', { status: 404 }))
        : real(input, init)) as typeof fetch;
    ok(
      await provider.uploadFile(
        { ...ctx, fetch: failingMappings },
        {
          mode: 'new-file',
          projectId: 'p1',
          containerId: folderContainerId('fa-files', 'fld-strict'),
          fileName: 'x.ifc',
        },
        bytesOf('X'),
      ),
    );
  });

  it('rejects a mode the manifest does not declare and an empty file', async () => {
    const { ctx, provider } = setup();
    const container = folderContainerId('fa-files', 'fld-ifc');
    await expect(
      provider.uploadFile(ctx, { mode: 'nope' as 'new-file', projectId: 'p1', containerId: container, fileName: 'x' }, bytesOf('X')),
    ).rejects.toThrow(/does not support write-back mode/);
    await expect(
      provider.uploadFile(ctx, { mode: 'new-file', projectId: 'p1', containerId: container, fileName: 'x.ifc' }, new ArrayBuffer(0)),
    ).rejects.toThrow(DaluxUploadError);
  });

  it.each([
    ['', /file name is required/],
    ['   ', /file name is required/],
    ['a/b.ifc', /slashes or control characters/],
    ['a\\b.ifc', /slashes or control characters/],
    ['a\nb.ifc', /slashes or control characters/],
    ['x'.repeat(256), /longer than 255 characters/],
  ])('refuses an invalid name %j before posting (#11632)', async (fileName, reason) => {
    const { ctx, provider, posts } = setup();
    const result = provider.uploadFile(
      ctx,
      { mode: 'new-file', projectId: 'p1', containerId: FILE_A.containerId, fileName },
      bytesOf('X'),
    );
    await expectDestinationRefused(result, reason);
    expect(posts()).toHaveLength(0);
  });

  describe('chunking', () => {
    const container = folderContainerId('fa-files', 'fld-ifc');
    const credentials = { baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'k' };

    async function run(size: number, partSizeBytes: number) {
      const { ctx, posts, provider } = setup();
      const payload = 'abcdefghij'.repeat(Math.ceil(size / 10)).slice(0, size);
      const progress: Array<[number, number]> = [];
      const result = ok(
        await uploadToDalux(
          ctx,
          credentials,
          { mode: 'new-file', projectId: 'p1', containerId: container, fileName: `n${size}.ifc` },
          bytesOf(payload),
          { onProgress: (sent, total) => progress.push([sent, total]) },
          { partSizeBytes },
        ),
      );
      const ranges = posts()
        .filter((call) => call.headers.has('content-range'))
        .map((call) => call.headers.get('content-range'));
      const stored = await textOf(provider, ctx, {
        projectId: 'p1',
        containerId: container,
        fileId: result.file.id,
        revisionId: result.revision.id,
      });
      return { ranges, progress, stored, payload };
    }

    it('splits on exact multiples without an empty trailing part', async () => {
      const { ranges, progress, stored, payload } = await run(30, 10);
      expect(ranges).toEqual(['bytes 0-9/30', 'bytes 10-19/30', 'bytes 20-29/30']);
      expect(progress).toEqual([[10, 30], [20, 30], [30, 30]]);
      expect(stored).toBe(payload);
    });

    it('puts the remainder in a short final part', async () => {
      const { ranges, stored, payload } = await run(25, 10);
      expect(ranges).toEqual(['bytes 0-9/25', 'bytes 10-19/25', 'bytes 20-24/25']);
      expect(stored).toBe(payload);
    });

    it('sends a payload of exactly one part and one smaller than a part as a single request', async () => {
      expect((await run(10, 10)).ranges).toEqual(['bytes 0-9/10']);
      expect((await run(3, 10)).ranges).toEqual(['bytes 0-2/3']);
    });

    it('defaults to parts no larger than the relay accepts', async () => {
      // The same-origin relay refuses a body over 4 MiB, so the default part
      // size must never exceed it, whatever Dalux itself would accept.
      expect(DALUX_DEFAULT_PART_BYTES).toBe(4 * 1024 * 1024);
      const { ctx, posts } = setup();
      const size = DALUX_DEFAULT_PART_BYTES * 2 + 5;
      await uploadToDalux(
        ctx,
        credentials,
        { mode: 'new-file', projectId: 'p1', containerId: container, fileName: 'default-parts.ifc' },
        new Uint8Array(size).buffer,
      );
      const ranges = posts()
        .filter((call) => call.headers.has('content-range'))
        .map((call) => call.headers.get('content-range'));
      const last = DALUX_DEFAULT_PART_BYTES * 2;
      expect(ranges).toEqual([
        `bytes 0-${DALUX_DEFAULT_PART_BYTES - 1}/${size}`,
        `bytes ${DALUX_DEFAULT_PART_BYTES}-${last - 1}/${size}`,
        `bytes ${last}-${size - 1}/${size}`,
      ]);
    });

    it('never exceeds the 100 MiB ceiling', async () => {
      const { ctx } = setup();
      await expect(
        uploadToDalux(
          ctx,
          credentials,
          { mode: 'new-file', projectId: 'p1', containerId: container, fileName: 'big.ifc' },
          bytesOf('X'),
          undefined,
          { partSizeBytes: 104_857_601 },
        ),
      ).rejects.toThrow(RangeError);
    });

    it('does not alias the caller buffer into the parts', async () => {
      const { ctx, posts } = setup();
      const buffer = bytesOf('abcdef');
      await uploadToDalux(
        ctx,
        credentials,
        { mode: 'new-file', projectId: 'p1', containerId: container, fileName: 'alias.ifc' },
        buffer,
        undefined,
        { partSizeBytes: 3 },
      );
      const part = posts().find((call) => call.headers.has('content-range'))?.body as Uint8Array;
      new Uint8Array(buffer).fill(0);
      expect(new TextDecoder().decode(part)).toBe('abc');
    });
  });

  describe('abort', () => {
    it('aborting before the first request posts nothing', async () => {
      const { ctx, provider, posts } = setup();
      const controller = new AbortController();
      controller.abort();
      await expect(
        provider.uploadFile(
          ctx,
          { mode: 'new-version', ref: FILE_A },
          bytesOf('X'),
          { signal: controller.signal },
        ),
      ).rejects.toThrow();
      expect(posts()).toHaveLength(0);
    });

    it('aborting between parts stops before finalize, so no file or revision appears', async () => {
      const { ctx, provider, posts } = setup();
      const controller = new AbortController();
      const container = folderContainerId('fa-files', 'fld-ifc');
      const promise = uploadToDalux(
        ctx,
        { baseUrl: DALUX_MOCK_BASE_URL, apiKey: 'k' },
        { mode: 'new-file', projectId: 'p1', containerId: container, fileName: 'abort.ifc' },
        bytesOf('abcdefghij'),
        { signal: controller.signal, onProgress: (sent) => sent >= 4 && controller.abort() },
        { partSizeBytes: 4 },
      );
      await expect(promise).rejects.toThrow();
      expect(posts().some((call) => call.path.endsWith('/finalize'))).toBe(false);
      const files = await provider.listFiles(ctx, 'p1', container);
      expect(files.items.map((file) => file.name)).not.toContain('abort.ifc');
    });
  });

  it.each(['GET', 'POST'])('propagates a network failure during %s (#11632)', async (method) => {
    const { ctx, provider } = setup();
    const failure = new TypeError('Failed to fetch');
    const fetch: typeof ctx.fetch = (input, init) =>
      (init?.method ?? 'GET') === method ? Promise.reject(failure) : ctx.fetch(input, init);
    await expect(
      provider.uploadFile({ ...ctx, fetch }, { mode: 'new-version', ref: FILE_A }, bytesOf('X')),
    ).rejects.toBe(failure);
  });

  it('surfaces a Dalux rejection at finalize with its status', async () => {
    const { ctx, provider } = setup();
    const real = ctx.fetch;
    const rejecting = ((input: RequestInfo | URL, init?: RequestInit) =>
      input.toString().includes('/finalize')
        ? Promise.resolve(new Response('Required property missing', { status: 400, statusText: 'Bad Request' }))
        : real(input, init)) as typeof fetch;
    await expect(
      provider.uploadFile(
        { ...ctx, fetch: rejecting },
        { mode: 'new-version', ref: FILE_A },
        bytesOf('X'),
      ),
    ).rejects.toThrow(/Dalux API 400.*Required property missing/);
  });

  it('forwards the node selector on every upload request when the user is on another node', async () => {
    const { ctx, provider, calls } = setup();
    const seen: string[] = [];
    const real = ctx.fetch;
    const spy = ((input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'POST') seen.push(new URL(input.toString()).searchParams.get('daluxNode') ?? '');
      return real(input, init);
    }) as typeof fetch;
    const nodeCtx = {
      ...ctx,
      fetch: spy,
      getPreference: (name: string) =>
        Promise.resolve(name === 'apiKey' ? 'k' : name === 'baseUrl' ? 'https://node2.field.dalux.com/service/api' : undefined),
    };
    ok(await provider.uploadFile(nodeCtx, { mode: 'new-version', ref: FILE_A }, bytesOf('X')));
    expect(seen).toEqual(['node2', 'node2', 'node2']);
    expect(calls.length).toBeGreaterThan(0);
  });
});

describe('upload helpers', () => {
  it('maps extensions to Dalux file types', () => {
    expect(daluxFileTypeFor('a.IFC')).toBe('model');
    expect(daluxFileTypeFor('a.ifczip')).toBe('model');
    expect(daluxFileTypeFor('plan.pdf')).toBe('drawing');
    expect(daluxFileTypeFor('notes.txt')).toBe('document');
    expect(daluxFileTypeFor('noextension')).toBe('document');
  });

  it('encodes Content-Disposition with an ASCII fallback and an RFC 5987 name', () => {
    expect(contentDisposition('file name.ifc')).toBe(
      `form-data; filename="file name.ifc"; filename*=UTF-8''file%20name.ifc`,
    );
    const value = contentDisposition(`Gebäude "A"'s (v2).ifc`);
    expect(value).toContain('filename="Geb_ude _A_\'s (v2).ifc"');
    expect(value).toContain(`filename*=UTF-8''Geb%C3%A4ude%20%22A%22%27s%20%28v2%29.ifc`);
  });
});


describe('base identity verification (#9526)', () => {
  function withIdentity(identity: Record<string, unknown>) {
    const base = setup();
    const ctx = createDaluxMockContext(async (input, init) => {
      const response = await base.fetchImpl(input, init);
      const url = String(input);
      if ((init?.method ?? 'GET') === 'GET' && url.endsWith('/files/file-a')) {
        const payload = await response.json() as { data: Record<string, unknown> };
        delete payload.data.fileRevisionId;
        delete payload.data.contentHash;
        Object.assign(payload.data, identity);
        return new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } });
      }
      return response;
    });
    let posts = 0;
    const recording = createDaluxMockContext(async (input, init) => { if (init?.method === 'POST') posts++; return ctx.fetch(input, init); });
    return { ctx: recording, posts: () => posts };
  }

  it('accepts a matching content hash even when the fresh file also has a revision ID', async () => {
    const { ctx } = withIdentity({ fileRevisionId: 'rev-1', contentHash: 'hash-one' });
    const result = await new DaluxBuildProvider().uploadFile(ctx, { mode: 'new-version', ref: FILE_A, baseRevisionId: 'hash-one' }, bytesOf('EDITED'));
    expect(result.ok).toBe(true);
  });

  it.each([{}, { fileRevisionId: '' }, { fileRevisionId: 'ifc-lite:dalux:no-revision-id' }])('refuses an unverifiable base without POST or progress (#11632): %j', async identity => {
    const { ctx, posts } = withIdentity(identity), progress: number[] = [];
    const result = new DaluxBuildProvider().uploadFile(
      ctx,
      { mode: 'new-version', ref: FILE_A, baseRevisionId: 'ifc-lite:dalux:no-revision-id' },
      bytesOf('EDITED'),
      { onProgress: sent => progress.push(sent) },
    );
    await expectDestinationRefused(result, /Cannot verify the base revision/);
    expect(posts()).toBe(0);
    expect(progress).toEqual([]);
  });
});

it('refuses a concrete base when fresh Dalux metadata has no comparable identity (#9526)', async () => {
  const inner = setup().fetchImpl;
  let posts = 0;
  const ctx = createDaluxMockContext(async (input, init) => {
    if (init?.method === 'POST') posts++;
    const response = await inner(input, init);
    if ((init?.method ?? 'GET') === 'GET' && String(input).endsWith('/files/file-a')) {
      const payload = await response.json() as { data: Record<string, unknown> };
      delete payload.data.fileRevisionId; delete payload.data.contentHash;
      return new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } });
    }
    return response;
  });
  const result = new DaluxBuildProvider().uploadFile(ctx, { mode: 'new-version', ref: FILE_A, baseRevisionId: 'rev-1' }, bytesOf('EDITED'));
  await expectDestinationRefused(result, /Cannot verify the base revision/);
  expect(posts).toBe(0);
});
