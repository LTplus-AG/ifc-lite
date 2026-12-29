/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite ask <file> "<question>" --json` must not exit 0 when the matched
 * recipe throws.
 *
 * `askCommand`'s recipe-execution catch (ask.ts) branches on `--json`: the
 * non-JSON path calls `fatal()`, which hard-exits 1; the JSON path prints
 * `{ error }` and falls through with no exit code set at all, so the process
 * exits 0 — a build pipeline reading only the exit code sees success on a
 * question that could not be answered. Same shape as the `ids --json`
 * always-exit-0 defect.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createHeadlessContext = vi.hoisted(() => vi.fn());
vi.mock('../loader.js', () => ({ createHeadlessContext, createReadOnlyContext: createHeadlessContext }));

const { askCommand, RECIPES } = await import('./ask.js');

function recipe(name: string) {
  const r = RECIPES.find((r) => r.name === name);
  if (!r) throw new Error(`recipe not found: ${name}`);
  return r;
}

interface StubQuery {
  byType?: (...types: string[]) => StubQuery;
  toArray?: () => ReadonlyArray<{ ref?: number | string; type?: string; name?: string; globalId?: string }>;
  count?: () => number;
}

interface WrappedQuery {
  byType: (...types: string[]) => WrappedQuery;
  toArray: () => ReadonlyArray<{ ref?: number | string; type?: string; name?: string; globalId?: string }>;
  count: () => number;
}

function stubBim(overrides: {
  query?: () => StubQuery;
  storeys?: () => ReadonlyArray<{ ref?: number | string; name?: string }>;
  contains?: (ref: number) => readonly unknown[];
  quantities?: (ref: number) => ReadonlyArray<{ name: string; quantities: ReadonlyArray<{ name: string; value: unknown }> }>;
  properties?: (ref: number) => ReadonlyArray<{ name: string; properties: ReadonlyArray<{ name: string; value: unknown }> }>;
  materials?: (ref: number) => { name?: string; materials?: readonly unknown[] } | null | undefined;
}) {
  const wrapQuery = (q: StubQuery): WrappedQuery => ({
    byType: (...types: string[]) => wrapQuery(q.byType ? q.byType(...types) : q),
    toArray: () => q.toArray?.() ?? [],
    count: () => q.count?.() ?? q.toArray?.().length ?? 0,
  });
  return {
    query: () => wrapQuery(overrides.query ? overrides.query() : {}),
    storeys: overrides.storeys ?? (() => []),
    contains: overrides.contains ?? (() => []),
    quantities: overrides.quantities ?? (() => []),
    properties: overrides.properties ?? (() => []),
    materials: overrides.materials ?? (() => null),
  };
}

it('list-materials groups object and string entries under the same material name (W1-10)', () => {
  const bim = stubBim({
    query: () => ({ toArray: () => [{ ref: 1 }, { ref: 2 }] }),
    materials: (ref) => ({ materials: [ref === 1 ? { name: 'Steel' } : 'Steel'] }),
  });
  expect(recipe('list-materials').execute(bim, {}).materials).toEqual([{ name: 'Steel', count: 2 }]);
});

describe('ask recipes — blank/whitespace name falls through to "(unnamed)"', () => {
  /**
   * Regression: a present-but-blank/whitespace `IfcBuilding.Name` was
   * chained with `buildings[0]?.name ?? '(unnamed)'`, which only falls
   * through on null/undefined, so the `answer:` string rendered
   * `Building: ` (or `Building:    `) instead of `Building: (unnamed)`.
   */
  it('building-name: blank Name falls through to "(unnamed)"', () => {
    const bim = stubBim({ query: () => ({ byType: () => ({ toArray: () => [{ name: '' }] }) }) });
    const result = recipe('building-name').execute(bim, {});
    expect(result.answer).toBe('Building: (unnamed)');
    expect(result.name).toBe('(unnamed)');
  });

  it('building-name: whitespace-only Name falls through to "(unnamed)"', () => {
    const bim = stubBim({ query: () => ({ byType: () => ({ toArray: () => [{ name: '   ' }] }) }) });
    const result = recipe('building-name').execute(bim, {});
    expect(result.answer).toBe('Building: (unnamed)');
  });

  it('building-name: a genuine name is returned unchanged (control)', () => {
    const bim = stubBim({ query: () => ({ byType: () => ({ toArray: () => [{ name: 'Main Building' }] }) }) });
    const result = recipe('building-name').execute(bim, {});
    expect(result.answer).toBe('Building: Main Building');
  });

  it('tallest-storey: blank storey Name falls through to "(unnamed)"', () => {
    const bim = stubBim({ storeys: () => [{ ref: 1, name: '' }], contains: () => [{}, {}] });
    const result = recipe('tallest-storey').execute(bim, {});
    expect(result.answer).toBe('Largest storey: (unnamed) with 2 elements');
    expect(result.storey).toBe('(unnamed)');
  });

  it('tallest-storey: a genuine storey Name is returned unchanged (control)', () => {
    const bim = stubBim({ storeys: () => [{ ref: 1, name: 'Level 1' }], contains: () => [{}] });
    const result = recipe('tallest-storey').execute(bim, {});
    expect(result.storey).toBe('Level 1');
  });

  it('largest-element: blank element Name falls through to "(unnamed)" in the answer', () => {
    const bim = stubBim({ query: () => ({ byType: () => ({ toArray: () => [{ ref: 1, type: 'IfcWall', name: '', globalId: 'G1' }] }) }), quantities: () => [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'GrossSideArea', value: 5 }] }] });
    const result = recipe('largest-element').execute(bim, {}, ['largest wall', 'wall'] as unknown as RegExpMatchArray);
    expect(result.answer).toContain('"(unnamed)"');
    expect(result.answer).not.toContain('""');
  });

  it('smallest-element: blank element Name falls through to "(unnamed)" in the answer', () => {
    const bim = stubBim({ query: () => ({ byType: () => ({ toArray: () => [{ ref: 1, type: 'IfcWall', name: '', globalId: 'G1' }] }) }), quantities: () => [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'GrossSideArea', value: 5 }] }] });
    const result = recipe('smallest-element').execute(bim, {}, ['smallest wall', 'wall'] as unknown as RegExpMatchArray);
    expect(result.answer).toContain('"(unnamed)"');
    expect(result.answer).not.toContain('""');
  });
});

describe('ask recipes — volume answers are scoped to building elements', () => {
  /**
   * `ask` answers about building elements the way `stats` does. An
   * IfcSpace or IfcAnnotation can carry a GrossVolume/NetVolume quantity
   * (spaces routinely do, for room-volume reporting) but is not a building
   * element, so it must not be summed into "total volume", "largest X" or
   * "smallest X" answers.
   */
  it('total-volume: an IfcSpace volume is excluded from the sum', () => {
    const bim = stubBim({
      query: () => ({
        toArray: () => [
          { ref: 1, type: 'IfcWall', name: 'Wall 1' },
          { ref: 2, type: 'IfcSpace', name: 'Room 1' },
        ],
      }),
      quantities: (ref: number) =>
        ref === 1
          ? [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'GrossVolume', value: 10 }] }]
          : [{ name: 'Qto_SpaceBaseQuantities', quantities: [{ name: 'GrossVolume', value: 1000 }] }],
    });
    const result = recipe('total-volume').execute(bim, {});
    expect(result.value).toBe(10);
  });

  it('total-volume: an IfcAnnotation volume is excluded from the sum', () => {
    const bim = stubBim({
      query: () => ({
        toArray: () => [
          { ref: 1, type: 'IfcWall', name: 'Wall 1' },
          { ref: 2, type: 'IfcAnnotation', name: 'Note' },
        ],
      }),
      quantities: (ref: number) =>
        ref === 1
          ? [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'GrossVolume', value: 10 }] }]
          : [{ name: 'Qto_Whatever', quantities: [{ name: 'GrossVolume', value: 1000 }] }],
    });
    const result = recipe('total-volume').execute(bim, {});
    expect(result.value).toBe(10);
  });

  it('total-volume: building-element volumes are still summed (control)', () => {
    const bim = stubBim({
      query: () => ({
        toArray: () => [
          { ref: 1, type: 'IfcWall', name: 'Wall 1' },
          { ref: 2, type: 'IfcSlab', name: 'Slab 1' },
        ],
      }),
      quantities: () => [{ name: 'Qto_BaseQuantities', quantities: [{ name: 'GrossVolume', value: 5 }] }],
    });
    const result = recipe('total-volume').execute(bim, {});
    expect(result.value).toBe(10);
  });
});

describe('askCommand when the matched recipe throws', () => {
  let stdout: string;
  let stderr: string;
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let previousExitCode: number | string | null | undefined;

  beforeEach(() => {
    stdout = '';
    stderr = '';
    previousExitCode = process.exitCode;
    process.exitCode = 0;
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      stderr += String(chunk);
      return true;
    });
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((): never => {
      throw new Error('process.exit called');
    });
    // A recipe throwing mid-execution (e.g. a backend/geometry failure) is
    // exactly what the shared try/catch in askCommand is there for; a `bim`
    // whose `query()` throws reaches it the same way a real failure would.
    createHeadlessContext.mockResolvedValue({
      bim: {
        query: () => {
          throw new Error('backend query failed');
        },
      },
      store: { schemaVersion: 'IFC4' },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = previousExitCode;
  });

  it('the human path hard-exits non-zero', async () => {
    await expect(askCommand(['model.ifc', 'how many walls'])).rejects.toThrow('process.exit called');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('the --json path must also report failure via the exit code', async () => {
    await askCommand(['model.ifc', 'how many walls', '--json']);

    const parsed = JSON.parse(stdout);
    expect(parsed.error).toBeTruthy();
    // This is the assertion the current code fails: nothing sets
    // process.exitCode (and process.exit is never called) on the --json path.
    expect(process.exitCode).not.toBe(0);
  });

  it('list-materials falls back past blank sub-material names to mat.name', () => {
    const bim = stubBim({
      query: () => ({ toArray: () => [{ ref: 1, type: 'IfcWall' }] }),
      materials: () => ({ name: 'Concrete', materials: [{ name: ' ' }] }),
    });
    const result = recipe('list-materials').execute(bim, { schemaVersion: 'IFC4' });
    expect(result.materials).toEqual([{ name: 'Concrete', count: 1 }]);
  });
});
