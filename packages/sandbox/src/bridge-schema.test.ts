/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcCreator, type BimContext } from '@ifc-lite/sdk';
import { NAMESPACE_SCHEMAS } from './bridge-schema.js';
import { creatorRegistry } from './creator-registry.js';
import { createSandbox } from './sandbox.js';

const CREATE_ONLY_PERMISSIONS = {
  query: false,
  mutate: false,
  viewer: false,
  export: true,
  model: false,
  lens: false,
  files: false,
} as const;

describe('bim.create bridge schema', () => {
  it('wires hosted element and profile helpers with their actual signatures', () => {
    const createNamespace = NAMESPACE_SCHEMAS.find((schema) => schema.name === 'create');
    expect(createNamespace).toBeDefined();

    const createProfile = createNamespace?.methods.find((method) => method.name === 'createProfile');
    expect(createProfile?.args).toEqual(['number', 'dump']);
    expect(createProfile?.paramNames).toEqual(['handle', 'profile']);

    const addIfcWallDoor = createNamespace?.methods.find((method) => method.name === 'addIfcWallDoor');
    expect(addIfcWallDoor?.args).toEqual(['number', 'number', 'dump']);
    expect(addIfcWallDoor?.paramNames).toEqual(['handle', 'wallId', 'params']);

    const addIfcWallWindow = createNamespace?.methods.find((method) => method.name === 'addIfcWallWindow');
    expect(addIfcWallWindow?.args).toEqual(['number', 'number', 'dump']);
    expect(addIfcWallWindow?.paramNames).toEqual(['handle', 'wallId', 'params']);
  });

  it('does not expose a namespace whose permission is disabled', async () => {
    // Counterfactual, not just a boundary check: bim.mutate (disabled here)
    // and bim.query (left enabled) are evaluated in the SAME session, so a
    // passing assertion on bim.mutate cannot be explained by the sandbox
    // being broken in general — bim.query proves the sandbox is otherwise
    // functional. mutate:false is also DEFAULT_PERMISSIONS' own default, so
    // this exercises the exact posture production code ships with.
    const sandbox = await createSandbox({} as BimContext, {
      permissions: { mutate: false, query: true },
    });
    try {
      await expect(sandbox.eval('typeof bim.mutate', { typescript: false })).resolves.toMatchObject({
        value: 'undefined',
      });
      await expect(sandbox.eval('bim.mutate.setName', { typescript: false })).rejects.toThrow();

      await expect(sandbox.eval('typeof bim.query', { typescript: false })).resolves.toMatchObject({
        value: 'object',
      });
    } finally {
      sandbox.dispose();
    }
  });

  it('isolates creator handles per sandbox session', async () => {
    const sandboxA = await createSandbox({} as BimContext, {
      permissions: CREATE_ONLY_PERMISSIONS,
    });
    const sandboxB = await createSandbox({} as BimContext, {
      permissions: CREATE_ONLY_PERMISSIONS,
    });

    try {
      const handleResult = await sandboxA.eval('bim.create.project({ Name: "Session A" })', {
        typescript: false,
      });
      const handle = handleResult.value as number;

      await expect(
        sandboxB.eval(`bim.create.toIfc(${handle})`, {
          typescript: false,
        }),
      ).rejects.toThrow('Invalid creator handle');
    } finally {
      sandboxA.dispose();
      sandboxB.dispose();
    }
  });

  it('names the failing IfcCreator method when dynamic dispatch encounters a non-callable property', () => {
    const createNamespace = NAMESPACE_SCHEMAS.find((schema) => schema.name === 'create');
    const getWorldPlacementId = createNamespace?.methods.find(
      (method) => method.name === 'getWorldPlacementId',
    );
    expect(getWorldPlacementId).toBeDefined();

    const sessionId = 'test-non-callable-dispatch';
    const creator = new IfcCreator({ Name: 'DispatchTest' });
    Object.defineProperty(creator, 'getWorldPlacementId', { value: null, configurable: true });
    const handle = creatorRegistry.registerForSession(sessionId, creator);
    try {
      expect(() =>
        getWorldPlacementId!.call({} as BimContext, [handle], { sandboxSessionId: sessionId }),
      ).toThrow('IfcCreator.getWorldPlacementId is not a function');
    } finally {
      creatorRegistry.removeSession(sessionId);
    }
  });

  it('carries storey-relative create placement and forbidden-key contracts', () => {
    const createNamespace = NAMESPACE_SCHEMAS.find((schema) => schema.name === 'create');
    const addIfcWall = createNamespace?.methods.find((method) => method.name === 'addIfcWall');
    expect(addIfcWall?.llmSemantics?.placement).toBe('storey-relative');
    expect(addIfcWall?.llmSemantics?.requiredKeys).toEqual(['Start', 'End', 'Thickness', 'Height']);

    const addIfcPlate = createNamespace?.methods.find((method) => method.name === 'addIfcPlate');
    expect(addIfcPlate?.llmSemantics?.forbiddenKeys?.some((entry) => entry.key === 'Height')).toBe(true);
  });

  it('wires spatial query methods with entity ref extraction and property aliasing', () => {
    const queryNamespace = NAMESPACE_SCHEMAS.find((schema) => schema.name === 'query');
    const storey = queryNamespace?.methods.find((method) => method.name === 'storey');
    const containedIn = queryNamespace?.methods.find((method) => method.name === 'containedIn');
    const storeys = queryNamespace?.methods.find((method) => method.name === 'storeys');
    expect(storey).toBeDefined();
    expect(containedIn).toBeDefined();
    expect(storeys).toBeDefined();

    const makeEntity = (expressId: number, name: string) => ({
      ref: { modelId: 'm1', expressId },
      globalId: `guid-${expressId}`,
      name,
      type: 'IfcBuildingStorey',
      description: '',
      objectType: '',
    });

    const mockSdk = {
      storey: (ref: { modelId: string; expressId: number }) =>
        makeEntity(ref.expressId + 100, 'Level 1'),
      containedIn: (ref: { modelId: string; expressId: number }) =>
        makeEntity(ref.expressId + 200, 'Container'),
      storeys: () => [makeEntity(10, 'Ground')],
    } as unknown as BimContext;

    const callContext = { sandboxSessionId: 'test-query-spatial' };
    expect(storey!.call(mockSdk, [{ ref: { modelId: 'm1', expressId: 12 } }], callContext)).toMatchObject({
      ref: { modelId: 'm1', expressId: 112 },
      name: 'Level 1',
      Name: 'Level 1',
    });
    expect(containedIn!.call(mockSdk, [{ modelId: 'm1', expressId: 13 }], callContext)).toMatchObject({
      ref: { modelId: 'm1', expressId: 213 },
      name: 'Container',
      Name: 'Container',
    });
    expect(storeys!.call(mockSdk, [], callContext)).toMatchObject([
      { ref: { modelId: 'm1', expressId: 10 }, name: 'Ground', Name: 'Ground' },
    ]);
  });

  it('exposes bim.model.units in NAMESPACE_SCHEMAS and forwards optional modelId (#15257)', async () => {
    const modelNamespace = NAMESPACE_SCHEMAS.find((schema) => schema.name === 'model');
    const unitsMethod = modelNamespace?.methods.find((method) => method.name === 'units');
    expect(unitsMethod).toBeDefined();

    const received: Array<string | undefined> = [];
    const mockSdk = {
      model: {
        units: (modelId?: string) => {
          received.push(modelId);
          return {
            length: { symbol: 'ft', siScale: 0.3048 },
            area: { symbol: 'ft²', siScale: 0.09290304 },
            volume: { unresolved: true as const },
          };
        },
      },
    } as unknown as BimContext;

    const sandbox = await createSandbox(mockSdk, {
      permissions: { model: true, query: false, viewer: false, mutate: false, export: false, lens: false, files: false },
    });
    try {
      const active = await sandbox.eval('bim.model.units()', { typescript: false });
      expect(active.value).toEqual({
        length: { symbol: 'ft', siScale: 0.3048 },
        area: { symbol: 'ft²', siScale: 0.09290304 },
        volume: { unresolved: true },
      });
      await sandbox.eval('bim.model.units("m2")', { typescript: false });
      expect(received).toEqual([undefined, 'm2']);
      await expect(sandbox.eval('bim.model.units("")', { typescript: false })).rejects.toThrow(
        'modelId must be a non-empty string when provided',
      );
    } finally {
      sandbox.dispose();
    }
  });

  it('forwards bim.export.csv onWarnings and quantityColumns (including maxColumns truncation) through the real QuickJS sandbox to both script logs and host callback (#15257)', async () => {
    const exportNs = NAMESPACE_SCHEMAS.find((ns) => ns.name === 'export');
    const csvMethod = exportNs?.methods.find((m) => m.name === 'csv');
    expect(csvMethod?.tsParamTypes?.[1]).toContain('quantityColumns');
    const hostWarnings: string[] = [];
    let receivedQtyCols: unknown;
    const mockSdk = {
      export: {
        csv: (_refs: unknown, options: {
          quantityColumns?: { nameIncludes?: string[]; maxColumns?: number; includeOpeningDimensions?: boolean };
          onWarnings?: (warnings: readonly string[]) => void;
        }) => {
          receivedQtyCols = options.quantityColumns;
          options.onWarnings?.([
            'CSV export omitted 2 quantity values with an unreadable unit.',
            'CSV export truncated 1 quantity column due to maxColumns (1): Qto_WallBaseQuantities.NetVolume (m³).',
          ]);
          return 'Name,Qto_WallBaseQuantities.GrossSideArea (m²)\nW1,';
        },
      },
    } as unknown as BimContext;

    const sandbox = await createSandbox(mockSdk, {
      permissions: { export: true, query: false, viewer: false, mutate: false, model: false, lens: false, files: false },
      onExportWarnings: (warnings) => hostWarnings.push(...warnings),
    });
    try {
      const result = await sandbox.eval(`
        bim.export.csv([{ ref: { modelId: 'm1', expressId: 1 } }], {
          columns: ['Name'],
          targetUnits: {
            length: { symbol: 'm', siScale: 1 },
            area: { symbol: 'm²', siScale: 1 },
            volume: { symbol: 'm³', siScale: 1 },
          },
          quantityColumns: { nameIncludes: ['area', 'volume'], maxColumns: 1, includeOpeningDimensions: true },
        });
      `, { typescript: false });
      expect(result.value).toBe('Name,Qto_WallBaseQuantities.GrossSideArea (m²)\nW1,');
      expect(receivedQtyCols).toEqual({ nameIncludes: ['area', 'volume'], maxColumns: 1, includeOpeningDimensions: true });
      expect(result.logs).toEqual([
        expect.objectContaining({
          level: 'warn',
          args: ['CSV export omitted 2 quantity values with an unreadable unit.'],
        }),
        expect.objectContaining({
          level: 'warn',
          args: ['CSV export truncated 1 quantity column due to maxColumns (1): Qto_WallBaseQuantities.NetVolume (m³).'],
        }),
      ]);
      expect(hostWarnings).toEqual([
        'CSV export omitted 2 quantity values with an unreadable unit.',
        'CSV export truncated 1 quantity column due to maxColumns (1): Qto_WallBaseQuantities.NetVolume (m³).',
      ]);
    } finally {
      sandbox.dispose();
    }
  });

  it('forwards bim.query.decomposes transitive option and ignores non-object second arguments (Step 1b)', async () => {
    const queryNs = NAMESPACE_SCHEMAS.find((ns) => ns.name === 'query');
    const decomposesMethod = queryNs?.methods.find((m) => m.name === 'decomposes');
    expect(decomposesMethod?.args).toEqual(['dump', 'dump']);
    expect(decomposesMethod?.paramNames).toEqual(['entity', 'options']);
    expect(decomposesMethod?.tsParamTypes).toEqual(['BimEntity', '{ transitive?: boolean } | undefined']);

    const calls: Array<{ expressId: number; options: unknown; argCount: number }> = [];
    const makePart = (expressId: number, name: string) => ({
      ref: { modelId: 'm1', expressId },
      globalId: `guid-${expressId}`,
      name,
      type: 'IfcMember',
      description: '',
      objectType: '',
    });
    const mockSdk = {
      decomposes(...args: [ref: { modelId: string; expressId: number }, options?: { transitive?: boolean }]) {
        const [ref, options] = args;
        calls.push({ expressId: ref.expressId, options, argCount: args.length });
        return options?.transitive === true
          ? [makePart(21, 'Level 1'), makePart(31, 'Level 2')]
          : [makePart(21, 'Level 1')];
      },
    } as unknown as BimContext;

    const sandbox = await createSandbox(mockSdk, {
      permissions: { query: true, mutate: false, viewer: false, export: false, model: false, lens: false, files: false },
    });
    try {
      const direct = await sandbox.eval(
        "bim.query.decomposes({ ref: { modelId: 'm1', expressId: 20 } })",
        { typescript: false },
      );
      expect(direct.value).toMatchObject([{ ref: { modelId: 'm1', expressId: 21 }, name: 'Level 1', Name: 'Level 1' }]);

      const transitive = await sandbox.eval(
        "bim.query.decomposes({ ref: { modelId: 'm1', expressId: 20 } }, { transitive: true })",
        { typescript: false },
      );
      expect(transitive.value).toMatchObject([
        { ref: { modelId: 'm1', expressId: 21 }, name: 'Level 1', Name: 'Level 1' },
        { ref: { modelId: 'm1', expressId: 31 }, name: 'Level 2', Name: 'Level 2' },
      ]);

      const mapped = await sandbox.eval(
        "[{ ref: { modelId: 'm1', expressId: 20 } }].map(bim.query.decomposes)",
        { typescript: false },
      );
      expect(mapped.value).toMatchObject([[{ ref: { modelId: 'm1', expressId: 21 }, name: 'Level 1', Name: 'Level 1' }]]);

      expect(calls).toEqual([
        { expressId: 20, options: undefined, argCount: 1 },
        { expressId: 20, options: { transitive: true }, argCount: 2 },
        { expressId: 20, options: undefined, argCount: 1 },
      ]);
    } finally {
      sandbox.dispose();
    }
  });
});
