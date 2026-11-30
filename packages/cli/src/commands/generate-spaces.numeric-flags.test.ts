/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const generateSpaces = vi.hoisted(() => vi.fn((..._args: unknown[]) => ({ storeys: [], totalDetected: 0, totalEmitted: 0, skippedExisting: 0 })));
vi.mock('@ifc-lite/create', () => ({ generateSpaces, listStoreys: () => [] }));
vi.mock('@ifc-lite/mutations', () => ({
  MutablePropertyView: class { setOnDemandExtractor() {} setQuantityExtractor() {} },
  StoreEditor: class {},
}));
vi.mock('@ifc-lite/export', () => ({ StepExporter: class {} }));
vi.mock('@ifc-lite/parser', () => ({ extractPropertiesOnDemand: () => ({}), extractQuantitiesOnDemand: () => ({}) }));
vi.mock('../loader.js', () => ({ createHeadlessContext: async () => ({ store: {} }) }));

import { generateSpacesCommand } from './generate-spaces.js';

// `Number('')` is 0, so `--snap ""` meant no snapping: a numeric flag must be a
// whole decimal number, or "auto".
describe('generate-spaces numeric flags are read exactly (#12129)', () => {
  let stderr: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    generateSpaces.mockClear();
    stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation((): never => { throw new Error('exit'); });
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['--snap', ''], ['--snap', '  '], ['--snap', '0,05'],
    ['--height', ''], ['--min-area', ''], ['--top-height', ''],
  ])('refuses %s %j', async (flag, value) => {
    await expect(generateSpacesCommand(['m.ifc', '--dry-run', flag, value])).rejects.toThrow('exit');
    expect(String(stderr.mock.calls.join(''))).toContain(flag);
    expect(generateSpaces).not.toHaveBeenCalled();
  });

  it.each(['--snap', '--height', '--min-area', '--top-height'])('refuses a trailing %s with no value', async (flag) => {
    await expect(generateSpacesCommand(['m.ifc', '--dry-run', flag])).rejects.toThrow('exit');
    expect(String(stderr.mock.calls.join(''))).toContain(`${flag} needs a value`);
    expect(generateSpaces).not.toHaveBeenCalled();
  });

  it('still accepts auto and plain decimals', async () => {
    await generateSpacesCommand(['m.ifc', '--dry-run', '--snap', '0.05', '--height', 'auto', '--min-area', '0.5']);
    expect(generateSpaces).toHaveBeenCalledOnce();
    expect(generateSpaces.mock.calls[0][2]).toMatchObject({ snap: 0.05, height: 'auto', minArea: 0.5 });
  });
});
