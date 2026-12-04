/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Draws a drawing-sheet SVG (frame, title block, scale bar, north arrow and
 * the drawing itself, all in paper millimetres) onto a jsPDF page as vector
 * operators and real text, instead of a raster.
 *
 * The sheet SVG's user unit IS the paper millimetre (`viewBox="0 0 W H"` on a
 * `W`mm x `H`mm sheet), and the page is a jsPDF `unit: 'mm'` page, so mapping
 * the SVG onto the full page at (0, 0, W, H) keeps every `stroke-width` a
 * print-millimetre width and every coordinate to scale.
 *
 * TEXT. The PDF standard fonts encode WinAnsi only, and jsPDF turns a string
 * holding one code point above U+00FF into NUL-interleaved bytes for the WHOLE
 * string (#11449). The sheet's text (title-block fields, element tags,
 * dimension values, DXF underlay labels) is therefore rewritten through
 * `toStandardFontText` BEFORE svg2pdf measures and prints it, the same
 * rewrite the other PDF writers use, so the width svg2pdf lays out is the
 * width of the text it prints.
 */
import { toStandardFontText } from '@/lib/document/standard-font-text';

/** The part of jsPDF that svg2pdf draws on; the real `jsPDF` instance satisfies it. */
type SvgPdfTarget = Parameters<typeof import('svg2pdf.js').svg2pdf>[1];

/** Rewrite every text node under a `<text>`/`<tspan>` into WinAnsi-printable text. */
function makeTextPrintable(root: Element): void {
  const walker = root.ownerDocument.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || !/^(text|tspan)$/i.test(parent.localName)) continue;
    const value = node.nodeValue ?? '';
    const printable = toStandardFontText(value).text;
    if (printable !== value) node.nodeValue = printable;
  }
}

/**
 * Draw `svg` over the whole `widthMm` x `heightMm` page of `doc`.
 *
 * Throws if the SVG does not parse or svg2pdf cannot draw it; the caller owns
 * the fallback, because a half-drawn page must not be delivered.
 */
export async function drawSheetSvgAsVector(doc: SvgPdfTarget, svg: string, widthMm: number, heightMm: number): Promise<void> {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const error = parsed.querySelector('parsererror');
  if (error) throw new Error(`Sheet SVG did not parse: ${error.textContent ?? ''}`);
  const { svg2pdf } = await import('svg2pdf.js/dist/svg2pdf.es.min.js');
  const el = document.adoptNode(parsed.documentElement);
  makeTextPrintable(el);
  // svg2pdf measures text and resolves styles through the live DOM, so the
  // element is attached (off-screen) for the duration.
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;left:-10000px;top:0;width:0;height:0;overflow:hidden';
  host.appendChild(el);
  document.body.appendChild(host);
  try {
    await svg2pdf(el as unknown as SVGElement, doc, { x: 0, y: 0, width: widthMm, height: heightMm });
  } finally {
    host.remove();
  }
}
