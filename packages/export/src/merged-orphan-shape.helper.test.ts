/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #12290: direct tests of the withholding helper on finished lines (the behavioural tests are in merged-orphan-shape.test.ts). */

import { describe, expect, it } from 'vitest';
import { withholdOrphanedShapes } from './merged-orphan-shape.js';

/**
 * The merge copies a source's STEP comments as written, so the finished lines
 * can carry them (merged-remap.ts). These run the withholding on such lines
 * directly. The dropped wall's shape is #50 -> #51 -> #52; the slab's own is
 * #100 -> #102 -> #101.
 */
describe('withholding reads STEP comments and merged ids as the grammar does (#12290)', () => {
  const wallShape = [`#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#51));`, `#51=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#52));`, `#52=IFCEXTRUDEDAREASOLID($,$,$,1.);`];
  const slabShape = [`#100=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));`, `#102=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#101));`, `#101=IFCEXTRUDEDAREASOLID($,$,$,2.);`];
  const slab = (shape: string, head = '#60=') => `${head}IFCSLAB('x',$,$,$,$,$,${shape},$,$);`;
  const layer = (members: string) => `#95=IFCPRESENTATIONLAYERASSIGNMENT('L',$,${members},$);`;

  it('keeps the surviving member of a layer whose list has a comment before it', () => {
    const lines = [...wallShape, ...slabShape, slab('#100'), layer('/* note */(#52,#101)')];
    expect(withholdOrphanedShapes(lines, new Set([50]))).toBe(3);
    expect(lines).toContain(layer('/* note */(#101)'));
  });

  it('keeps the surviving member of a layer whose list has a comment after it', () => {
    const lines = [...wallShape, ...slabShape, slab('#100'), layer('(#52,#101)/* note */')];
    expect(withholdOrphanedShapes(lines, new Set([50]))).toBe(3);
    expect(lines).toContain(layer('(#101)/* note */'));
  });

  it('preserves surrounding and surviving item comments when rewriting a comment-wrapped layer list (#12740)', () => {
    const lines = [...wallShape, ...slabShape, slab('#100'), layer("/* c */(/* a */#52,/* b */#101)/* d */")];
    expect(withholdOrphanedShapes(lines, new Set([50]))).toBe(3);
    expect(lines).toContain(layer('/* c */(/* b */#101)/* d */'));

    const apostrophe = [...wallShape, ...slabShape, slab('#100'), layer("/* don't #52 */(#52,#101)/* end */")];
    expect(withholdOrphanedShapes(apostrophe, new Set([50]))).toBe(3);
    expect(apostrophe).toContain(layer("/* don't #52 */(#101)/* end */"));
  });

  it('keeps a shape a kept record names after a comment with an apostrophe', () => {
    const lines = [...wallShape, slab(`/* ' */#50`)];
    expect(withholdOrphanedShapes(lines, new Set([50]))).toBe(0);
    expect(lines).toHaveLength(4);
  });

  it('does not count a #N inside a comment as a reference', () => {
    const lines = [...wallShape, ...slabShape, slab(`/* was #52 */#100`)];
    expect(withholdOrphanedShapes(lines, new Set([50]))).toBe(3);
    expect(lines.some((line) => line.startsWith('#52='))).toBe(false);
  });

  it('indexes a record with a comment in its head, so its shape stays', () => {
    for (const head of ['#60=/* c */', '#60/* c */=', '/* c */#60=']) {
      const lines = [...wallShape, slab('#50', head)];
      expect(withholdOrphanedShapes(lines, new Set([50])), head).toBe(0);
      expect(lines, head).toHaveLength(4);
    }
  });

  it('reads merged ids beyond the source-id limit, so a layer keeps its surviving member', () => {
    const big = (n: number) => 5_000_000_000 + n;
    const lines = [
      `#${big(50)}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${big(51)}));`, `#${big(51)}=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#${big(52)}));`,
      `#${big(52)}=IFCEXTRUDEDAREASOLID($,$,$,1.);`, `#${big(101)}=IFCEXTRUDEDAREASOLID($,$,$,2.);`,
      `#${big(60)}=IFCSLAB('x',$,$,$,$,$,#${big(101)},$,$);`,
      `#${big(95)}=IFCPRESENTATIONLAYERASSIGNMENT('L',$,(#${big(52)},#${big(101)}),$);`,
    ];
    expect(withholdOrphanedShapes(lines, new Set([big(50)]))).toBe(3);
    expect(lines).toContain(`#${big(95)}=IFCPRESENTATIONLAYERASSIGNMENT('L',$,(#${big(101)}),$);`);
  });

  it('indexes a record the grammar lets start with whitespace, so its shape stays and its list is repaired', () => {
    const lines = [...wallShape, ...slabShape, slab('#50', ' #60=')];
    expect(withholdOrphanedShapes(lines, new Set([50]))).toBe(0);
    expect(lines).toContain(' #60=IFCSLAB(\'x\',$,$,$,$,$,#50,$,$);');
  });

  it('repairs a layer list written with leading whitespace', () => {
    const lines = [...wallShape, ...slabShape, slab('#100'), ` ${layer('(#52,#101)')}`];
    expect(withholdOrphanedShapes(lines, new Set([50]))).toBe(3);
    expect(lines.some((line) => line.trim() === layer('(#101)'))).toBe(true);
  });
});
