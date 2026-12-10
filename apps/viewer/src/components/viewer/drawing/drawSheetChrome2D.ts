/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Architectural sheet chrome renderers for `Drawing2DCanvas` in sheet mode:
 * paper background with shadow, outer/inner frame borders, title block grid
 * & text fields, graphic scale bar, and north arrow.
 *
 * Paper stays white with black drafting ink regardless of viewer UI theme
 * (#5496): a sheet models a physical printed page.
 */

import type { DrawingSheet } from '@ifc-lite/drawing-2d';

const PAPER_WHITE = '#ffffff';
const PAPER_BORDER = '#cccccc';
const SHEET_INK = '#000000';
const LABEL_MUTED = '#666666';

export interface SheetMmMapper {
  mmToScreen: (mm: number) => number;
  mmToScreenX: (x: number) => number;
  mmToScreenY: (y: number) => number;
  viewScale: number;
}

export interface TitleBlockRect {
  tbX: number;
  tbY: number;
  tbW: number;
  tbH: number;
}

export function drawSheetPaperAndFrame(
  ctx: CanvasRenderingContext2D,
  sheet: DrawingSheet,
  mapper: SheetMmMapper,
): { innerLeft: number; innerTop: number; innerWidth: number; innerHeight: number } {
  const { paper, frame } = sheet;
  const { mmToScreen, mmToScreenX, mmToScreenY, viewScale } = mapper;

  // 1. Paper background (white with drop shadow)
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.2)';
  ctx.shadowBlur = 10 * (viewScale > 0.5 ? 1 : viewScale * 2);
  ctx.shadowOffsetX = 3;
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = PAPER_WHITE;
  ctx.fillRect(mmToScreenX(0), mmToScreenY(0), mmToScreen(paper.widthMm), mmToScreen(paper.heightMm));
  ctx.restore();

  ctx.strokeStyle = PAPER_BORDER;
  ctx.lineWidth = 1;
  ctx.strokeRect(mmToScreenX(0), mmToScreenY(0), mmToScreen(paper.widthMm), mmToScreen(paper.heightMm));

  // 2. Frame borders
  const frameLeft = frame.margins.left + frame.margins.bindingMargin;
  const frameTop = frame.margins.top;
  const frameRight = paper.widthMm - frame.margins.right;
  const frameBottom = paper.heightMm - frame.margins.bottom;
  const frameWidth = frameRight - frameLeft;
  const frameHeight = frameBottom - frameTop;

  ctx.strokeStyle = SHEET_INK;
  ctx.lineWidth = Math.max(1, mmToScreen(frame.border.outerLineWeight));
  ctx.strokeRect(mmToScreenX(frameLeft), mmToScreenY(frameTop), mmToScreen(frameWidth), mmToScreen(frameHeight));

  const innerLeft = frameLeft + frame.border.borderGap;
  const innerTop = frameTop + frame.border.borderGap;
  const innerWidth = frameWidth - 2 * frame.border.borderGap;
  const innerHeight = frameHeight - 2 * frame.border.borderGap;

  if (frame.border.borderGap > 0) {
    ctx.lineWidth = Math.max(0.5, mmToScreen(frame.border.innerLineWeight));
    ctx.strokeRect(mmToScreenX(innerLeft), mmToScreenY(innerTop), mmToScreen(innerWidth), mmToScreen(innerHeight));
  }

  return { innerLeft, innerTop, innerWidth, innerHeight };
}

export function drawSheetTitleBlock(
  ctx: CanvasRenderingContext2D,
  titleBlock: DrawingSheet['titleBlock'],
  innerFrame: { innerLeft: number; innerTop: number; innerWidth: number; innerHeight: number },
  mapper: SheetMmMapper,
): TitleBlockRect {
  const { innerLeft, innerTop, innerWidth, innerHeight } = innerFrame;
  const { mmToScreen, mmToScreenX, mmToScreenY } = mapper;

  let tbX: number, tbY: number, tbW: number, tbH: number;
  switch (titleBlock.position) {
    case 'bottom-full':
      tbW = innerWidth;
      tbH = titleBlock.heightMm;
      tbX = innerLeft;
      tbY = innerTop + innerHeight - tbH;
      break;
    case 'right-strip':
      tbW = titleBlock.widthMm;
      tbH = innerHeight;
      tbX = innerLeft + innerWidth - tbW;
      tbY = innerTop;
      break;
    default:
      tbW = titleBlock.widthMm;
      tbH = titleBlock.heightMm;
      tbX = innerLeft + innerWidth - tbW;
      tbY = innerTop + innerHeight - tbH;
      break;
  }

  ctx.strokeStyle = SHEET_INK;
  ctx.lineWidth = Math.max(1, mmToScreen(titleBlock.borderWeight));
  ctx.strokeRect(mmToScreenX(tbX), mmToScreenY(tbY), mmToScreen(tbW), mmToScreen(tbH));

  const logoSpace = titleBlock.logo ? 50 : 0;
  const revisionSpace = titleBlock.showRevisionHistory ? 20 : 0;
  const availableWidth = tbW - logoSpace - 5;
  const availableHeight = tbH - revisionSpace - 4;
  const numCols = 2;

  const fieldsByRow = new Map<number, typeof titleBlock.fields>();
  for (const field of titleBlock.fields) {
    const row = field.row ?? 0;
    if (!fieldsByRow.has(row)) fieldsByRow.set(row, []);
    fieldsByRow.get(row)!.push(field);
  }

  const rowCount = Math.max(...Array.from(fieldsByRow.keys()), 0) + 1;
  const rowHeights: number[] = [];
  let totalMinHeight = 0;
  for (let r = 0; r < rowCount; r++) {
    const fields = fieldsByRow.get(r) || [];
    const maxFontSize = fields.length > 0 ? Math.max(...fields.map(f => f.fontSize)) : 3;
    const labelSize = Math.min(maxFontSize * 0.5, 2.2);
    const minRowHeight = labelSize + 1 + maxFontSize + 2;
    rowHeights.push(minRowHeight);
    totalMinHeight += minRowHeight;
  }

  const rowScaleFactor = totalMinHeight > availableHeight ? availableHeight / totalMinHeight : 1;
  const scaledRowHeights = rowHeights.map(h => h * rowScaleFactor);
  const colWidth = availableWidth / numCols;
  const gridStartX = tbX + logoSpace + 2;
  const gridStartY = tbY + 2;

  const rowYPositions: number[] = [gridStartY];
  for (let i = 0; i < scaledRowHeights.length - 1; i++) {
    rowYPositions.push(rowYPositions[i] + scaledRowHeights[i]);
  }

  ctx.strokeStyle = SHEET_INK;
  ctx.lineWidth = Math.max(0.5, mmToScreen(titleBlock.gridWeight));
  for (let i = 1; i < rowCount; i++) {
    const lineY = rowYPositions[i];
    ctx.beginPath();
    ctx.moveTo(mmToScreenX(gridStartX), mmToScreenY(lineY));
    ctx.lineTo(mmToScreenX(gridStartX + availableWidth - 4), mmToScreenY(lineY));
    ctx.stroke();
  }

  for (const [row, fields] of fieldsByRow) {
    if (fields.some(f => (f.colSpan ?? 1) < 2)) {
      const centerX = gridStartX + colWidth;
      ctx.beginPath();
      ctx.moveTo(mmToScreenX(centerX), mmToScreenY(rowYPositions[row]));
      ctx.lineTo(mmToScreenX(centerX), mmToScreenY(rowYPositions[row] + scaledRowHeights[row]));
      ctx.stroke();
    }
  }

  for (const [row, fields] of fieldsByRow) {
    const rowY = rowYPositions[row];
    if (rowY === undefined) continue;
    const screenRowH = mmToScreen(scaledRowHeights[row] ?? 5);
    if (screenRowH < 4) continue;

    for (const field of fields) {
      const col = field.col ?? 0;
      const fieldX = gridStartX + col * colWidth + 1.5;
      const effectiveScale = rowScaleFactor < 1 ? rowScaleFactor : 1;
      const labelFontMm = Math.min(field.fontSize * 0.45, 2.2) * Math.max(effectiveScale, 0.7);
      const valueFontMm = field.fontSize * Math.max(effectiveScale, 0.7);
      const screenLabelFont = mmToScreen(labelFontMm);
      const screenValueFont = mmToScreen(valueFontMm);
      if (screenLabelFont < 3) continue;

      const screenRowY = mmToScreenY(rowY);
      const screenFieldX = mmToScreenX(fieldX);

      ctx.font = `${screenLabelFont}px Arial, sans-serif`;
      ctx.fillStyle = LABEL_MUTED;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(field.label, screenFieldX, screenRowY + mmToScreen(0.3));

      const valueY = screenRowY + mmToScreen(labelFontMm + 0.5);
      ctx.font = `${field.fontWeight === 'bold' ? 'bold ' : ''}${screenValueFont}px Arial, sans-serif`;
      ctx.fillStyle = SHEET_INK;
      ctx.fillText(field.value, screenFieldX, valueY);
    }
  }

  return { tbX, tbY, tbW, tbH };
}

/**
 * Draw graphic scale bar inside the bottom-left of the title block.
 * Guards against non-finite / non-positive `totalLengthM` and `scaleFactor`
 * before entering the halving/doubling loops so degenerate inputs never wedge.
 */
export function drawSheetScaleBar(
  ctx: CanvasRenderingContext2D,
  scaleBar: DrawingSheet['scaleBar'],
  effectiveScaleFactor: number,
  tb: TitleBlockRect,
  mapper: SheetMmMapper,
): void {
  if (
    !scaleBar.visible ||
    tb.tbH <= 10 ||
    scaleBar.totalLengthM <= 0 ||
    !Number.isFinite(scaleBar.totalLengthM) ||
    !Number.isFinite(effectiveScaleFactor) ||
    effectiveScaleFactor <= 0
  ) {
    return;
  }

  const { mmToScreen, mmToScreenX, mmToScreenY } = mapper;
  const sbX = tb.tbX + 3;
  const sbY = tb.tbY + tb.tbH - 8;
  const maxBarWidth = Math.min(tb.tbW * 0.3, 50);

  let targetLengthM = scaleBar.totalLengthM;
  let sbLengthMm = targetLengthM * effectiveScaleFactor;
  while (sbLengthMm > maxBarWidth && targetLengthM > 0.5) {
    targetLengthM /= 2;
    sbLengthMm = targetLengthM * effectiveScaleFactor;
  }
  while (sbLengthMm < maxBarWidth * 0.3 && targetLengthM < 100) {
    targetLengthM *= 2;
    sbLengthMm = targetLengthM * effectiveScaleFactor;
  }

  sbLengthMm = Math.min(sbLengthMm, maxBarWidth);
  const actualTotalLength = sbLengthMm / effectiveScaleFactor;
  const sbHeight = Math.min(scaleBar.heightMm, 3);
  const divisions = scaleBar.primaryDivisions;
  const divWidth = sbLengthMm / divisions;

  for (let i = 0; i < divisions; i++) {
    ctx.fillStyle = i % 2 === 0 ? scaleBar.fillColor : PAPER_WHITE;
    ctx.fillRect(mmToScreenX(sbX + i * divWidth), mmToScreenY(sbY), mmToScreen(divWidth), mmToScreen(sbHeight));
  }

  ctx.strokeStyle = scaleBar.strokeColor;
  ctx.lineWidth = Math.max(1, mmToScreen(scaleBar.lineWeight));
  ctx.strokeRect(mmToScreenX(sbX), mmToScreenY(sbY), mmToScreen(sbLengthMm), mmToScreen(sbHeight));

  const labelFontSize = Math.max(7, mmToScreen(1.8));
  ctx.font = `${labelFontSize}px Arial, sans-serif`;
  ctx.fillStyle = SHEET_INK;
  ctx.textBaseline = 'top';
  const labelScreenY = mmToScreenY(sbY + sbHeight) + 1;

  ctx.textAlign = 'left';
  ctx.fillText('0', mmToScreenX(sbX), labelScreenY);

  ctx.textAlign = 'right';
  const endLabel = actualTotalLength < 1
    ? `${(actualTotalLength * 100).toFixed(0)}cm`
    : `${actualTotalLength.toFixed(0)}m`;
  ctx.fillText(endLabel, mmToScreenX(sbX + sbLengthMm), labelScreenY);
}

export function drawSheetNorthArrow(
  ctx: CanvasRenderingContext2D,
  northArrow: DrawingSheet['northArrow'],
  tb: TitleBlockRect,
  mapper: SheetMmMapper,
): void {
  if (northArrow.style === 'none' || tb.tbH <= 10) return;
  const { mmToScreen, mmToScreenX, mmToScreenY } = mapper;
  const naSize = Math.min(northArrow.sizeMm, 8, tb.tbH * 0.6);
  const naX = tb.tbX + tb.tbW - naSize - 5;
  const naY = tb.tbY + tb.tbH - naSize / 2 - 3;

  ctx.save();
  ctx.translate(mmToScreenX(naX), mmToScreenY(naY));
  ctx.rotate((northArrow.rotation * Math.PI) / 180);

  const arrowLen = mmToScreen(naSize);
  ctx.fillStyle = SHEET_INK;
  ctx.beginPath();
  ctx.moveTo(0, -arrowLen / 2);
  ctx.lineTo(-arrowLen / 6, arrowLen / 2);
  ctx.lineTo(0, arrowLen / 3);
  ctx.lineTo(arrowLen / 6, arrowLen / 2);
  ctx.closePath();
  ctx.fill();

  const nFontSize = Math.max(8, mmToScreen(2.5));
  ctx.font = `bold ${nFontSize}px Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText('N', 0, -arrowLen / 2 - 1);
  ctx.restore();
}
