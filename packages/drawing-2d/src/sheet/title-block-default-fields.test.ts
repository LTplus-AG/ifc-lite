/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `DEFAULT_TITLE_BLOCK_FIELDS` is exported: a consumer that renders it as it
 * is, without the viewer's model-aware resolver, must still get a titled
 * drawing ("Section"), not a blank one (#12572 review).
 */

import { describe, it, expect } from 'vitest';
import { renderTitleBlock, type FrameInnerBounds } from './title-block-renderer.js';
import { DEFAULT_SCALE_BAR } from './scale-bar-types.js';
import { DEFAULT_TITLE_BLOCK_FIELDS, type TitleBlockConfig } from './title-block-types.js';
import type { DrawingScale } from '../styles.js';

const FRAME: FrameInnerBounds = { x: 0, y: 0, width: 420, height: 297 };
const SCALE: DrawingScale = { name: '1:100', factor: 100, useCase: 'test' };

describe('DEFAULT_TITLE_BLOCK_FIELDS rendered directly', () => {
  it('prints "Section" as the Drawing Title', () => {
    const block: TitleBlockConfig = {
      layout: 'standard', position: 'bottom-right', widthMm: 180, heightMm: 60,
      borderWeight: 0.5, gridWeight: 0.25, fields: DEFAULT_TITLE_BLOCK_FIELDS.map((f) => ({ ...f })), logo: null,
      showRevisionHistory: false, maxRevisionEntries: 0,
    };
    const svg = renderTitleBlock(block, FRAME, [], { scaleBar: { ...DEFAULT_SCALE_BAR }, scale: SCALE, effectiveScaleFactor: 10 }).svgElements;
    const texts = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    expect(texts[texts.indexOf('Drawing Title') + 1]).toBe('Section');
  });
});
