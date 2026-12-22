/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Registry routes reading a layer whose stored provenance manifest has no
 * author, or a blank principal: a push carrying one, and a stored layer from older history (an
 * FS registry predating the push-time gate) going through review and merge.
 */

import { describe, expect, it } from 'vitest';
import { PROVENANCE_KEY, computeLayerId, createProvenanceManifest, setProvenance } from '@ifc-lite/ifcx';
import type { IfcxFile } from '@ifc-lite/ifcx';
import { startCollabServer } from '../src/index.js';
import { MemoryLayerRegistry } from '../src/layer-registry.js';

const FIRE = 'bsi::ifc::v5a::Pset_FireSafety::FireRating';

function layer(manifest: unknown, fire: string): IfcxFile {
  const file: IfcxFile = {
    header: {
      id: '',
      ifcxVersion: 'ifcx_alpha',
      dataVersion: '1.0.0',
      author: 'test',
      timestamp: '2026-06-10T00:00:00.000Z',
      ...(manifest === undefined ? {} : { [PROVENANCE_KEY]: manifest }),
    } as IfcxFile['header'],
    imports: [],
    schemas: {},
    data: [{ path: 'wall-1', attributes: { [FIRE]: fire } }],
  };
  return { ...file, header: { ...file.header, id: computeLayerId(file) } };
}

const authorless = { v: 1, intent: 'From another tool', created: '2026-06-10T00:00:00.000Z', base: null };

/** A registry holding one layer stored before pushes were validated. */
class RegistryWithLegacyLayer extends MemoryLayerRegistry {
  constructor(private readonly legacy: IfcxFile) {
    super();
  }
  override hasLayer(id: string): boolean {
    return id === this.legacy.header.id || super.hasLayer(id);
  }
  override loadLayer(id: string): IfcxFile {
    return id === this.legacy.header.id ? structuredClone(this.legacy) : super.loadLayer(id);
  }
}

describe('registry routes on a manifest with no author (#12390)', () => {
  it('refuses an authenticated push of one as unbound to the credential', async () => {
    const server = await startCollabServer({
      port: 0,
      layerRegistry: true,
      authorizeRegistry: 'authenticate',
      authenticate: () => ({ userId: 'mallory', role: 'editor' }),
    });
    try {
      const port = (server.httpServer.address() as { port: number }).port;
      const pushed = await fetch(`http://127.0.0.1:${port}/api/v1/layers`, {
        method: 'POST',
        body: JSON.stringify(layer(authorless, 'REI90')),
      });
      expect(pushed.status).toBe(403);
      expect(((await pushed.json()) as { error: string }).error).toMatch(/must match the authenticated principal/);
    } finally {
      await server.stop();
    }
  });

  it('validates the manifest as pushed, not as it reads back', async () => {
    const server = await startCollabServer({ port: 0, layerRegistry: true, authorizeRegistry: null });
    try {
      const port = (server.httpServer.address() as { port: number }).port;
      const valid = createProvenanceManifest({ author: { kind: 'human', principal: 'alice' }, intent: 'x', base: null });
      const missingMerge: Record<string, unknown> = { ...valid };
      delete missingMerge.merge;
      for (const manifest of [null, missingMerge]) {
        const pushed = await fetch(`http://127.0.0.1:${port}/api/v1/layers`, {
          method: 'POST',
          body: JSON.stringify(layer(manifest, 'REI90')),
        });
        expect(pushed.status).toBe(409);
        expect(((await pushed.json()) as { code: string }).code).toBe('invalid-provenance');
      }
      const ok = setProvenance(layer(undefined, 'REI90'), valid);
      const pushed = await fetch(`http://127.0.0.1:${port}/api/v1/layers`, {
        method: 'POST',
        body: JSON.stringify({ ...ok, header: { ...ok.header, id: computeLayerId(ok) } }),
      });
      expect(pushed.status).toBe(201);
    } finally {
      await server.stop();
    }
  });

  // A blank or whitespace principal names nobody at the policy gates, like an
  // absent author: approval cannot be checked against an author, so the
  // protected-ref merge refuses it.
  it.each([
    ['no author', authorless],
    ['an empty principal', { ...authorless, author: { kind: 'human', principal: '' } }],
    ['a whitespace principal', { ...authorless, author: { kind: 'human', principal: ' \t ' } }],
  ])('approves a stored layer with %s, then refuses to merge it onto a protected ref', async (_, manifest) => {
    const legacy = layer(manifest, 'REI90');
    const server = await startCollabServer({ port: 0, layerRegistry: { store: new RegistryWithLegacyLayer(legacy) }, authorizeRegistry: null });
    try {
      const port = (server.httpServer.address() as { port: number }).port;
      const url = `http://127.0.0.1:${port}/api/v1`;
      const send = (method: string, path: string, body: unknown) =>
        fetch(`${url}${path}`, { method, body: JSON.stringify(body) });
      const root = setProvenance(
        layer(undefined, 'REI60'),
        createProvenanceManifest({ author: { kind: 'human', principal: 'alice' }, intent: 'Import', base: null })
      );
      const rootFile = { ...root, header: { ...root.header, id: computeLayerId(root) } };
      expect((await send('POST', '/layers', rootFile)).status).toBe(201);
      await send('PUT', '/refs/prod', { layers: [rootFile.header.id], policy: { requireHumanApproval: true } });

      const opened = await send('POST', '/reviews', { layer_id: legacy.header.id, into: 'prod', reviewers: ['anonymous'] });
      const { id } = (await opened.json()) as { id: string };
      const approved = await send('POST', `/reviews/${id}/feedback`, {
        decisions: [{ entity: 'wall-1', decision: 'accept' }],
        status: 'approved',
      });
      expect(approved.status).toBe(200);

      const merged = await send('POST', '/refs/prod/merge', { candidate: legacy.header.id });
      expect(merged.status).toBe(403);
      expect(((await merged.json()) as { reason?: string }).reason).toMatch(/no provenance author \(none stated, or a blank principal\)/);
    } finally {
      await server.stop();
    }
  });
});
