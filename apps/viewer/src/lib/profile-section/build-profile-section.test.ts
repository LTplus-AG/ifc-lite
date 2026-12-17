/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProfileSection } from '@ifc-lite/create';
import {
  DEFAULT_SECTIONS,
  buildProfileSection,
  updateProfileSectionDimension,
  type NonRectangleProfileType,
} from './build-profile-section.js';

test('#13379 buildProfileSection applies finite own overrides per variant and ignores foreign or non-finite values', () => {
  assert.deepEqual(
    buildProfileSection('I', { OverallWidth: 0.25, OverallDepth: Number.NaN, WebThickness: Number.POSITIVE_INFINITY, Radius: 9 }),
    { ...DEFAULT_SECTIONS.I, OverallWidth: 0.25 },
  );
  assert.deepEqual(
    buildProfileSection('L', { Depth: 0.14, Width: 0.12, Thickness: 0.012, Girth: 0.5 }),
    { Type: 'L', Depth: 0.14, Width: 0.12, Thickness: 0.012 },
  );
  assert.deepEqual(
    buildProfileSection('T', { Depth: 0.18, FlangeWidth: 0.15, WebThickness: 0.009, FlangeThickness: 0.014 }),
    { Type: 'T', Depth: 0.18, FlangeWidth: 0.15, WebThickness: 0.009, FlangeThickness: 0.014 },
  );
  assert.deepEqual(
    buildProfileSection('U', { Depth: 0.22, FlangeWidth: 0.08, WebThickness: 0.007, FlangeThickness: 0.012 }),
    { Type: 'U', Depth: 0.22, FlangeWidth: 0.08, WebThickness: 0.007, FlangeThickness: 0.012 },
  );
  assert.deepEqual(
    buildProfileSection('C', { Depth: 0.2, Width: 0.075, WallThickness: 0.004, Girth: 0.025 }),
    { Type: 'C', Depth: 0.2, Width: 0.075, WallThickness: 0.004, Girth: 0.025 },
  );
  assert.deepEqual(
    buildProfileSection('Circle', { Radius: 0.25, WallThickness: 0.01 }),
    { Type: 'Circle', Radius: 0.25 },
  );
  assert.deepEqual(
    buildProfileSection('RectangleHollow', { XDim: 0.2, YDim: 0.12, WallThickness: 0.01 }),
    { Type: 'RectangleHollow', XDim: 0.2, YDim: 0.12, WallThickness: 0.01 },
  );
  assert.deepEqual(
    buildProfileSection('CircleHollow', { Radius: 0.12, WallThickness: 0.008 }),
    { Type: 'CircleHollow', Radius: 0.12, WallThickness: 0.008 },
  );

  // Inherited properties on prototype chains must not override defaults.
  const inherited = Object.create({ Radius: 0.99 }) as Record<string, number>;
  assert.deepEqual(buildProfileSection('Circle', inherited), DEFAULT_SECTIONS.Circle);

  // Empty override map returns an equal copy of each default section.
  for (const kind of Object.keys(DEFAULT_SECTIONS) as NonRectangleProfileType[]) {
    assert.deepEqual(buildProfileSection(kind), DEFAULT_SECTIONS[kind]);
  }
});

test('#13379 updateProfileSectionDimension updates valid variant keys, preserves fillets, and ignores foreign keys', () => {
  const rect: ProfileSection = { Type: 'Rectangle', XDim: 0.3, YDim: 0.5 };
  assert.deepEqual(updateProfileSectionDimension(rect, 'XDim', 0.4), { Type: 'Rectangle', XDim: 0.4, YDim: 0.5 });
  assert.equal(updateProfileSectionDimension(rect, 'Radius', 0.2), rect);

  const filletedI: ProfileSection = { ...DEFAULT_SECTIONS.I, FilletRadius: 0.008 };
  assert.deepEqual(
    updateProfileSectionDimension(filletedI, 'OverallWidth', 0.18),
    { ...filletedI, OverallWidth: 0.18 },
  );
  assert.deepEqual(
    updateProfileSectionDimension(filletedI, 'FilletRadius', 0.012),
    { ...filletedI, FilletRadius: 0.012 },
  );
  assert.equal(updateProfileSectionDimension(filletedI, 'Girth', 0.02), filletedI);
  assert.equal(updateProfileSectionDimension(filletedI, 'Type', 1), filletedI);

  assert.deepEqual(
    updateProfileSectionDimension(DEFAULT_SECTIONS.C, 'InternalFilletRadius', 0.006),
    { ...DEFAULT_SECTIONS.C, InternalFilletRadius: 0.006 },
  );
  assert.deepEqual(
    updateProfileSectionDimension(DEFAULT_SECTIONS.RectangleHollow, 'OuterFilletRadius', 0.015),
    { ...DEFAULT_SECTIONS.RectangleHollow, OuterFilletRadius: 0.015 },
  );
  assert.deepEqual(
    updateProfileSectionDimension(DEFAULT_SECTIONS.CircleHollow, 'WallThickness', 0.01),
    { ...DEFAULT_SECTIONS.CircleHollow, WallThickness: 0.01 },
  );
  assert.equal(updateProfileSectionDimension(DEFAULT_SECTIONS.Circle, 'OverallWidth', 0.5), DEFAULT_SECTIONS.Circle);
});
