/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Appearance number fields keep the typed text and follow their value when it
 * changes from outside. #12305: the text was copied in an effect, so each
 * outside change committed once with the old number first.
 */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, renderCommits } from '@/test/render.js';
import { DEFAULT_APPEARANCE_SETTINGS } from '@/lib/appearance/settings.js';
import { AppearancePdfFields } from './AppearancePdfFields.js';
import { AppearanceMappingFields } from './AppearanceMappingFields.js';
import type { AppearancePdfControls } from './pdf-controls.js';

afterEach(cleanup);

const ignore = () => {};
const field = (label: string) => (container: HTMLElement) =>
  container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.value;
const pdf = (patch: Partial<AppearancePdfControls>): AppearancePdfControls => ({
  documentId: 'document-1', documentName: 'Survey.pdf', pageCount: 3, pageNumber: 1,
  rotation: 0, pageSizePoints: [720, 360], cropPoints: [0, 0, 720, 360], requestedDpi: 144,
  onPageChange: ignore, onRotationChange: ignore, onCropChange: ignore, onDpiChange: ignore, ...patch,
});

it('#12305 AppearancePdfFields shows a new page number on its first commit', () => {
  const fields = (pageNumber: number) => <AppearancePdfFields pdf={pdf({ pageNumber })} disabled={false} onInvalid={ignore} />;
  const ui = renderCommits(fields(1), field('PDF page number'));
  assert.deepEqual(ui.rerender(fields(2)), ['2']);
});

it('#12305 AppearancePdfCrop shows a new margin on its first commit', () => {
  const fields = (left: number) => <AppearancePdfFields pdf={pdf({ cropPoints: [left, 0, 720, 360] })} disabled={false} onInvalid={ignore} />;
  const ui = renderCommits(fields(0), field('PDF crop left margin (mm)'));
  assert.deepEqual(ui.rerender(fields(72)), ['25.4']);
});

it('#12305 AppearanceMappingFields shows a new tile width on its first commit', () => {
  const fields = (tileWidth: number) => <AppearanceMappingFields settings={{ ...DEFAULT_APPEARANCE_SETTINGS, tileWidth }}
    onChange={ignore} disabled={false} onInvalid={ignore} />;
  const ui = renderCommits(fields(1), field('Tile width (m)'));
  assert.deepEqual(ui.rerender(fields(2.5)), ['2.5']);
});
