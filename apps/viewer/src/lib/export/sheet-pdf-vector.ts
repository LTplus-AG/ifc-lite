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
 *
 * BASELINES (#13076). svg2pdf 2.9 takes a text baseline from `vertical-align`
 * or `alignment-baseline`, never `dominant-baseline`, which the sheet writers
 * centre text with. `carryDominantBaseline` copies one onto the other and
 * `textWithBaselineInUserUnits` corrects the size of the shift jsPDF 4.2 then
 * applies. The shifts are jsPDF's (`middle` puts a capital's centre on the
 * anchor), within about 0.1 em of a browser's.
 */
import { toStandardFontText } from '@/lib/document/standard-font-text';

/** The part of jsPDF that svg2pdf draws on; the real `jsPDF` instance satisfies it. */
type SvgPdfTarget = Parameters<typeof import('svg2pdf.js').svg2pdf>[1];

/**
 * `dominant-baseline` keyword to the `alignment-baseline` keyword svg2pdf maps
 * onto the nearest jsPDF baseline. `auto` and `alphabetic` are carried too:
 * svg2pdf inherits `alignment-baseline`, so a child resetting its baseline
 * must say so.
 */
const ALIGNMENT_FOR_DOMINANT: Readonly<Record<string, string>> = {
  auto: 'baseline',
  alphabetic: 'baseline',
  middle: 'middle',
  central: 'central',
  mathematical: 'mathematical',
  hanging: 'hanging',
  ideographic: 'text-bottom',
  'text-before-edge': 'text-top',
  'text-top': 'text-top',
  'text-after-edge': 'text-bottom',
  'text-bottom': 'text-bottom',
};

/**
 * Give every element that sets `dominant-baseline`, as an attribute or in its
 * `style`, the `alignment-baseline` svg2pdf reads. The inline style is read as
 * the DOM resolves it (the last declaration wins, `!important` holds, an
 * unsupported value is dropped) and beats the attribute, as in CSS. (A
 * `<style>` sheet rule is not read.)
 */
function carryDominantBaseline(root: Element): void {
  for (const el of [root, ...Array.from(root.querySelectorAll('[dominant-baseline], [style*="dominant-baseline"]'))]) {
    const inline = 'style' in el && el.style instanceof CSSStyleDeclaration ? el.style.getPropertyValue('dominant-baseline') : '';
    const keyword = inline || el.getAttribute('dominant-baseline');
    const alignment = ALIGNMENT_FOR_DOMINANT[keyword?.trim().toLowerCase() ?? ''];
    if (alignment && !el.hasAttribute('alignment-baseline')) el.setAttribute('alignment-baseline', alignment);
  }
}

/** jsPDF 4.2 `text()`'s y shift for `baseline`, in the units of `size`; null when it shifts nothing. */
function jsPdfBaselineShift(baseline: string | undefined, size: number, lineHeightFactor: number): number | null {
  const descent = size * (lineHeightFactor - 1);
  switch (baseline) {
    case 'bottom': return -descent;
    case 'top': return size - descent;
    case 'hanging': return size - 2 * descent;
    case 'middle': return size / 2 - descent;
    default: return null;
  }
}

/**
 * jsPDF computes that shift from its internal font size divided by the scale
 * factor. Under svg2pdf (jsPDF's advanced API) the internal size is already in
 * SVG user units, so on a millimetre page the shift came out 2.83x too small.
 * This applies the same shift in user units and prints on the alphabetic
 * baseline. The advanced API's `getFontSize()` is the internal size times the
 * scale factor.
 */
function textWithBaselineInUserUnits(doc: SvgPdfTarget, text: SvgPdfTarget['text']): SvgPdfTarget['text'] {
  return function (...args: Parameters<SvgPdfTarget['text']>) {
    const [content, x, y, options] = args;
    const size = doc.getFontSize() / doc.internal.scaleFactor;
    const shift = jsPdfBaselineShift(options?.baseline, size, options?.lineHeightFactor ?? doc.getLineHeightFactor());
    if (shift === null || typeof y !== 'number') return text.apply(doc, args);
    return text.call(doc, content, x, y + shift, { ...options, baseline: 'alphabetic' });
  } as SvgPdfTarget['text'];
}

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

const SVG_DATA_URL = /^\s*data:image\/svg\+xml(;[^,]*)?,/i;
const DATA_URL = /^\s*data:/i;
const RASTER_DATA_URL = /^\s*data:image\/([^/,;]+)(?:;[^,;=]+=[^,;=]+)*(?:;(base64))?,([\s\S]*)$/i;
const MAX_EMBEDDED_SVG_DEPTH = 8;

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
 * Canonical `data:image/<format>;base64,...` key matching what svg2pdf constructs
 * and passes to `doc.addImage`. Falls back to the trimmed href when malformed so
 * a broken data URL still tracks as its own unsatisfied image entry.
 */
function canonicalizeImageDataUrl(href: string): string {
  const match = RASTER_DATA_URL.exec(href);
  if (!match) return href.trim();
  const [, format, encoding, payload] = match;
  try {
    const raw = encoding === 'base64' ? atob(payload.replace(/\s/g, '')) : decodeURIComponent(payload);
    return `data:image/${format};base64,${btoa(raw)}`;
  } catch {
    return href.trim();
  }
}

interface RasterImageTracker {
  /** Remaining expected `addImage` calls keyed by canonical data URL. */
  remainingByDataUrl: Map<string, number>;
  /** All canonical raster data URLs seen anywhere in the SVG tree (including `<defs>`). */
  knownDataUrls: Set<string>;
  /** Remaining expected `addImage` calls for non-`data:` URLs (HTTP/blob/relative). */
  remainingExternal: number;
}

function createRasterImageTracker(): RasterImageTracker {
  return { remainingByDataUrl: new Map(), knownDataUrls: new Set(), remainingExternal: 0 };
}

function recordExpectedRasterImage(href: string, tracker: RasterImageTracker, inDefs: boolean): void {
  if (DATA_URL.test(href)) {
    const key = canonicalizeImageDataUrl(href);
    tracker.knownDataUrls.add(key);
    if (!inDefs) {
      tracker.remainingByDataUrl.set(key, (tracker.remainingByDataUrl.get(key) ?? 0) + 1);
    }
    return;
  }
  if (!inDefs) tracker.remainingExternal += 1;
}

/**
 * An SVG logo reaches the sheet as `<image href="data:image/svg+xml...">`, so
 * its text lives inside the href where `makeTextPrintable` cannot see it, and
 * svg2pdf would print it unnormalised. Rewrite the text inside every embedded
 * SVG recursively, and collect every raster `<image>` (top-level or nested)
 * into `tracker` keyed by canonical payload so a nested PNG succeeding can
 * never cancel out a different image (such as an AVIF) that svg2pdf drops.
 */
function prepareEmbeddedSvgsAndCollectImages(
  root: Element,
  tracker: RasterImageTracker,
  depth = 0,
  inDefs = false,
): void {
  for (const image of Array.from(root.getElementsByTagName('image'))) {
    const insideDefs = inDefs || image.closest('defs') !== null;
    // Match svg2pdf's attribute precedence (`xlink:href || href`) for counting.
    const activeAttr = image.getAttribute('xlink:href')
      ? 'xlink:href'
      : (image.getAttribute('href') ? 'href' : null);
    for (const attr of ['href', 'xlink:href'] as const) {
      const href = image.getAttribute(attr);
      if (!href) continue;
      const isActive = attr === activeAttr;
      if (SVG_DATA_URL.test(href)) {
        const markup = decodeSvgDataUrl(href);
        if (markup === null) continue;
        const inner = new DOMParser().parseFromString(markup, 'image/svg+xml');
        if (inner.querySelector('parsererror')) continue;
        makeTextPrintable(inner.documentElement);
        carryDominantBaseline(inner.documentElement);
        if (depth < MAX_EMBEDDED_SVG_DEPTH) {
          prepareEmbeddedSvgsAndCollectImages(
            inner.documentElement,
            isActive ? tracker : createRasterImageTracker(),
            depth + 1,
            insideDefs,
          );
        }
        // Percent-encoded, not base64: svg2pdf decodes a base64 payload with `atob` and no UTF-8 step,
        // so any non-ASCII character that survives the rewrite (an en dash) would print as mojibake,
        // while its percent-encoded branch goes through `decodeURIComponent`.
        const normalized = new XMLSerializer().serializeToString(inner.documentElement);
        image.setAttribute(attr, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalized)}`);
      } else if (isActive) {
        recordExpectedRasterImage(href, tracker, insideDefs);
      }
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
  carryDominantBaseline(el);
  const tracker = createRasterImageTracker();
  prepareEmbeddedSvgsAndCollectImages(el, tracker);
  // svg2pdf measures text and resolves styles through the live DOM, so the
  // element is attached (off-screen) for the duration.
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;left:-10000px;top:0;width:0;height:0;overflow:hidden';
  host.appendChild(el);
  document.body.appendChild(host);
  const addImage = doc.addImage;
  doc.addImage = function (...args: Parameters<SvgPdfTarget['addImage']>) {
    const result = addImage.apply(doc, args);
    // Only reached when jsPDF did not throw; credit only the matching image entry
    // so an embedded nested PNG never masks an unrelated dropped image.
    const imageData = typeof args[0] === 'string' ? args[0] : null;
    if (imageData !== null && tracker.remainingByDataUrl.has(imageData)) {
      const remaining = tracker.remainingByDataUrl.get(imageData) ?? 0;
      if (remaining > 0) tracker.remainingByDataUrl.set(imageData, remaining - 1);
    } else if ((imageData === null || !tracker.knownDataUrls.has(imageData)) && tracker.remainingExternal > 0) {
      tracker.remainingExternal -= 1;
    }
    return result;
  } as SvgPdfTarget['addImage'];
  const text = doc.text;
  doc.text = textWithBaselineInUserUnits(doc, text);
  try {
    await svg2pdf(el, doc, { x: 0, y: 0, width: widthMm, height: heightMm });
  } finally {
    doc.addImage = addImage;
    doc.text = text;
    host.remove();
  }
  let missing = tracker.remainingExternal;
  for (const remaining of tracker.remainingByDataUrl.values()) missing += remaining;
  return missing > 0
    ? [`${missing === 1 ? 'An image' : `${missing} images`} on the sheet (for example the title-block logo) could not be embedded in the PDF ` +
      `and ${missing === 1 ? 'was' : 'were'} left out. Use a PNG or JPEG image, or the SVG export.`]
    : [];
}
