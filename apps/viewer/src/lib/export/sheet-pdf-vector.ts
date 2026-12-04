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

const SVG_DATA_URL = /^data:image\/svg\+xml(;[^,]*)?,/i;

/** `data:image/svg+xml` payload as text, or null when it is not one or cannot be decoded. */
function decodeSvgDataUrl(href: string): string | null {
  const head = SVG_DATA_URL.exec(href);
  if (!head) return null;
  const body = href.slice(head[0].length);
  try {
    if (/;base64/i.test(head[1] ?? '')) {
      const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    }
    return decodeURIComponent(body);
  } catch {
    return null;
  }
}

/**
 * An SVG logo reaches the sheet as `<image href="data:image/svg+xml...">`, so
 * its text lives inside the href where `makeTextPrintable` cannot see it, and
 * svg2pdf would print it unnormalised. Rewrite the text inside the embedded
 * SVG the same way and put the result back (a PNG or JPEG logo is untouched).
 */
function makeEmbeddedSvgTextPrintable(root: Element): void {
  for (const image of Array.from(root.getElementsByTagName('image'))) {
    for (const attr of ['href', 'xlink:href']) {
      const href = image.getAttribute(attr);
      const markup = href ? decodeSvgDataUrl(href) : null;
      if (href === null || markup === null) continue;
      const inner = new DOMParser().parseFromString(markup, 'image/svg+xml');
      if (inner.querySelector('parsererror')) continue;
      makeTextPrintable(inner.documentElement);
      // Percent-encoded, not base64: svg2pdf decodes a base64 payload with `atob` and no UTF-8 step,
      // so any non-ASCII character that survives the rewrite (an en dash) would print as mojibake,
      // while its percent-encoded branch goes through `decodeURIComponent`.
      const normalized = new XMLSerializer().serializeToString(inner.documentElement);
      image.setAttribute(attr, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalized)}`);
    }
  }
}

/** A real `<svg>` root, narrowed without a cast. */
function isSvgRoot(el: Element): el is SVGElement {
  return el.localName === 'svg';
}

/**
 * Draw `svg` over the whole `widthMm` x `heightMm` page of `doc`.
 *
 * Throws if the SVG does not parse or svg2pdf cannot draw it; the caller owns
 * the fallback, because a half-drawn page must not be delivered.
 *
 * svg2pdf does not throw for a raster `<image>` it cannot embed (a format
 * jsPDF does not read, such as AVIF): it logs a console warning and draws
 * nothing, so a title-block logo would vanish without a trace. Each raster
 * image of the sheet is therefore counted against the images jsPDF actually
 * took, and the returned notices name any that are missing. The export is
 * still delivered: dropping a logo is not worth a raster sheet.
 */
export async function drawSheetSvgAsVector(doc: SvgPdfTarget, svg: string, widthMm: number, heightMm: number): Promise<string[]> {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const error = parsed.querySelector('parsererror');
  if (error) throw new Error(`Sheet SVG did not parse: ${error.textContent ?? ''}`);
  const { svg2pdf } = await import('svg2pdf.js/dist/svg2pdf.es.min.js');
  const el = document.adoptNode(parsed.documentElement);
  if (!isSvgRoot(el)) throw new Error('Sheet SVG has no <svg> root');
  makeTextPrintable(el);
  makeEmbeddedSvgTextPrintable(el);
  // svg2pdf measures text and resolves styles through the live DOM, so the
  // element is attached (off-screen) for the duration.
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;left:-10000px;top:0;width:0;height:0;overflow:hidden';
  host.appendChild(el);
  document.body.appendChild(host);
  // Every `<image>` that is not an SVG (those are drawn as vector) must reach `addImage`.
  const expected = Array.from(el.getElementsByTagName('image')).filter((image) => {
    const href = image.getAttribute('href') ?? image.getAttribute('xlink:href');
    return href !== null && !SVG_DATA_URL.test(href);
  }).length;
  let embedded = 0;
  const addImage = doc.addImage;
  doc.addImage = function (...args: Parameters<SvgPdfTarget['addImage']>) {
    const result = addImage.apply(doc, args);
    embedded += 1; // only reached when jsPDF did not throw
    return result;
  } as SvgPdfTarget['addImage'];
  try {
    await svg2pdf(el, doc, { x: 0, y: 0, width: widthMm, height: heightMm });
  } finally {
    doc.addImage = addImage;
    host.remove();
  }
  const missing = expected - embedded;
  return missing > 0
    ? [`${missing === 1 ? 'An image' : `${missing} images`} on the sheet (for example the title-block logo) could not be embedded in the PDF ` +
      `and ${missing === 1 ? 'was' : 'were'} left out. Use a PNG or JPEG image, or the SVG export.`]
    : [];
}
