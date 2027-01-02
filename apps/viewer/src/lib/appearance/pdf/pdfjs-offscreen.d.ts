/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type {
  RenderParameters,
  RenderTask,
} from 'pdfjs-dist/types/src/display/api.js';

/**
 * PDF.js's runtime `CanvasGraphics` renders onto `OffscreenCanvas` and
 * `OffscreenCanvasRenderingContext2D` in workers, but its bundled
 * `RenderParameters` types only declare DOM `HTMLCanvasElement` and
 * `CanvasRenderingContext2D`.
 */
declare module 'pdfjs-dist/types/src/display/api.js' {
  interface PDFPageProxy {
    render(
      params: Omit<RenderParameters, 'canvas' | 'canvasContext'> & {
        canvas: HTMLCanvasElement | OffscreenCanvas | null;
        canvasContext?:
          | CanvasRenderingContext2D
          | OffscreenCanvasRenderingContext2D
          | undefined;
      },
    ): RenderTask;
  }
}
