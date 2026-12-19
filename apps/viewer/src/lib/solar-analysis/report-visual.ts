/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  assumptions, mapCaption, mapScale, numberText, roofMap, roofSummary, staleWarning,
  type Scenario,
} from './report-data.js';

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function svgRect(
  box: { x: number; y: number; width: number; height: number }, height: number, style: string,
): string {
  return `<rect x="${box.x}" y="${height - box.y - box.height}" width="${box.width}" height="${box.height}" ${style}/>`;
}

export function reportHtml(scenarios: Scenario[], stale: boolean, notes: string[]): string {
  const sections = scenarios.map(({ study, title, metadata, faces, warnings }) => {
    const scale = mapScale(scenarios, study.metric);
    const roofs = faces.map(roof => {
      const { width, height } = roof.face;
      const map = roofMap(roof, study.metric, study.options.step, scale);
      const tiles = map.tiles.map(tile => svgRect(tile, height, `fill="${tile.color}"`));
      const panels = roof.panels.map(panel => svgRect(panel, height,
        'fill="none" stroke="white" stroke-width="1.2" vector-effect="non-scaling-stroke"'));
      const legend = Number.isFinite(scale.min) ? scale.palette.map(color =>
        `<span class="swatch" style="background-color:${color}"></span>`).join('') : '';
      return `<article><h3>${escapeHtml(roof.label)}</h3><p>${escapeHtml(roofSummary(roof, study.metric))}</p>
<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Roof solar map" viewBox="0 0 ${width} ${height}">
${tiles.join('')}${panels.join('')}</svg><p>${legend} ${escapeHtml(mapCaption(scale, map.approximate))}</p></article>`;
    });
    return `<section><h2>${escapeHtml(title)}</h2>${warnings.map(warning =>
      `<p class="warning">${escapeHtml(warning)}</p>`).join('')}<dl>${metadata.map(([key, value]) =>
      `<dt>${escapeHtml(key)}</dt><dd>${escapeHtml(value)}</dd>`).join('')}</dl>${roofs.join('')}</section>`;
  });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Solar study report</title><style>
body{font:16px system-ui,sans-serif;line-height:1.5;max-width:72rem;margin:auto;padding:1rem;color:#182333}
.scenarios{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,26rem),1fr));gap:1.5rem}
dt{font-weight:700} dd{margin:0 0 .5rem;overflow-wrap:anywhere} article{break-inside:avoid}
svg{display:block;width:100%;height:16rem;background:#626b78}
.swatch{display:inline-block;width:1rem;height:.75rem} .warning{font-weight:700}
@media print{body{font-size:11pt} svg,.swatch{print-color-adjust:exact;-webkit-print-color-adjust:exact}}
</style></head><body><h1>Solar study report</h1>
${stale ? `<p class="warning">${staleWarning}</p>` : ''}
${notes.length ? `<p>${escapeHtml(notes.join(' '))}</p>` : ''}
<div class="scenarios">${sections.join('')}</div><h2>Assumptions</h2><ul>
${assumptions.map(assumption => `<li>${escapeHtml(assumption)}</li>`).join('')}</ul></body></html>`;
}

export async function reportPdf(scenarios: Scenario[], stale: boolean, notes: string[]): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ compress: true, precision: 3 });
  const left = 15;
  const width = 180;
  const bottom = 277;
  let y = 17;
  function reserve(height: number) {
    if (y + height <= bottom) return;
    pdf.addPage();
    y = 17;
  }
  function layoutText(text: string, size: number) {
    pdf.setFontSize(size);
    // The built-in Helvetica face supports WinAnsi. Preserve unsupported characters as Unicode code points.
    const printable = text.replace(/[\r\n\t]/g, ' ').replace(/[^\x20-\x7e\xa0-\xff–—]/gu, char =>
      '[U+' + char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0') + ']');
    const lines: string[] = pdf.splitTextToSize(printable, width);
    return { lines, lineHeight: size * 0.43 };
  }
  function textHeight(text: string, size: number) {
    const { lines, lineHeight } = layoutText(text, size);
    return lines.length * lineHeight + 2;
  }
  function paragraph(text: string, size = 10) {
    const { lines, lineHeight } = layoutText(text, size);
    for (const line of lines) {
      reserve(lineHeight);
      pdf.text(line, left, y);
      y += lineHeight;
    }
    y += 2;
  }

  paragraph('Solar study report', 20);
  if (stale) paragraph(staleWarning, 12);
  for (const note of notes) paragraph(note);
  for (const assumption of assumptions) paragraph(assumption);
  for (const scenario of scenarios) {
    pdf.addPage();
    y = 17;
    paragraph(scenario.title, 16);
    for (const warning of scenario.warnings) paragraph(warning);
    for (const [key, value] of scenario.metadata) paragraph(`${key}: ${value}`);
    const { metric, options } = scenario.study;
    const scale = mapScale(scenarios, metric);
    for (const roof of scenario.faces) {
      const { width: w, height: h } = roof.face;
      const factor = Math.min(width / w, 85 / h);
      const map = roofMap(roof, metric, options.step, scale);
      const summary = roofSummary(roof, metric);
      // Long escaped names can span pages. Repeat the roof number above the graphic.
      const heading = textHeight(roof.label, 13) > 95 ? `Roof ${roof.index}` : roof.label;
      if (heading !== roof.label) paragraph(heading + ' — ' + roof.label, 10);
      const caption = mapCaption(scale, map.approximate);
      const extent = `Extent: ${numberText(w)} × ${numberText(h)} m`;
      const graphicHeight = h * factor + 4 + (Number.isFinite(scale.min) ? 7 : 0);
      reserve(textHeight(heading, 13) + textHeight(summary, 10) + graphicHeight
        + textHeight(caption, 10) + textHeight(extent, 10));
      paragraph(heading, 13);
      paragraph(summary);
      reserve(graphicHeight);
      pdf.setFillColor('#626b78');
      pdf.rect(left, y, w * factor, h * factor, 'F');
      for (const tile of map.tiles) {
        pdf.setFillColor(tile.color);
        pdf.rect(left + tile.x * factor, y + (h - tile.y - tile.height) * factor,
          tile.width * factor, tile.height * factor, 'F');
      }
      pdf.setDrawColor('#ffffff');
      pdf.setLineWidth(0.25);
      for (const panel of roof.panels) {
        pdf.rect(left + panel.x * factor, y + (h - panel.y - panel.height) * factor,
          panel.width * factor, panel.height * factor);
      }
      y += h * factor + 4;
      if (Number.isFinite(scale.min)) {
        scale.palette.forEach((color, index) => {
          pdf.setFillColor(color);
          pdf.rect(left + index * 9, y, 9, 3, 'F');
        });
        y += 7;
      }
      paragraph(caption);
      paragraph(extent);
    }
  }
  return pdf.output('blob');
}
