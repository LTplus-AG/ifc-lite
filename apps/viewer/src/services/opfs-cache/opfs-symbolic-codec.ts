/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Binary packing/unpacking of `FlatSymbolic` (IfcGrid + IfcAnnotation overlay
 * primitives) inside `meta.bin` so symbolic grids and annotations render on
 * Frame 1 of an OPFS reopen with 0.00% pixel diff and zero overlay worker parse.
 */

import type { FlatSymbolic } from '../../lib/overlay-parse/symbolic-flat.js';
import { validPayloadRef, type PayloadPacker, type PayloadRef } from './opfs-format.js';

export interface SerializedFlatSymbolic {
  typeNames: string[];
  textContent: string[];
  textAlignment: string[];
  polyPoints: PayloadRef;
  polyStart: PayloadRef;
  polyOwner: PayloadRef;
  polyWorldY: PayloadRef;
  polyFlags: PayloadRef;
  polyType: PayloadRef;
  circleCenterX: PayloadRef;
  circleCenterY: PayloadRef;
  circleRadius: PayloadRef;
  circleStartAngle: PayloadRef;
  circleEndAngle: PayloadRef;
  circleOwner: PayloadRef;
  circleWorldY: PayloadRef;
  circleFlags: PayloadRef;
  circleType: PayloadRef;
  textX: PayloadRef;
  textY: PayloadRef;
  textDirX: PayloadRef;
  textDirY: PayloadRef;
  textHeight: PayloadRef;
  textTargetPx: PayloadRef;
  textColor: PayloadRef;
  textOwner: PayloadRef;
  textWorldY: PayloadRef;
  textType: PayloadRef;
  fillPoints: PayloadRef;
  fillPointStart: PayloadRef;
  fillHoles: PayloadRef;
  fillHoleStart: PayloadRef;
  fillColor: PayloadRef;
  fillHatch: PayloadRef;
  fillOwner: PayloadRef;
  fillGeometryItem: PayloadRef;
  fillWorldY: PayloadRef;
  fillFlags: PayloadRef;
  fillBackground?: PayloadRef;
  fillType: PayloadRef;
}

export function packFlatSymbolic(flat: FlatSymbolic, packer: PayloadPacker): SerializedFlatSymbolic {
  return {
    typeNames: flat.typeNames,
    textContent: flat.textContent,
    textAlignment: flat.textAlignment,
    polyPoints: packer.place(flat.polyPoints),
    polyStart: packer.place(flat.polyStart),
    polyOwner: packer.place(flat.polyOwner),
    polyWorldY: packer.place(flat.polyWorldY),
    polyFlags: packer.place(flat.polyFlags),
    polyType: packer.place(flat.polyType),
    circleCenterX: packer.place(flat.circleCenterX),
    circleCenterY: packer.place(flat.circleCenterY),
    circleRadius: packer.place(flat.circleRadius),
    circleStartAngle: packer.place(flat.circleStartAngle),
    circleEndAngle: packer.place(flat.circleEndAngle),
    circleOwner: packer.place(flat.circleOwner),
    circleWorldY: packer.place(flat.circleWorldY),
    circleFlags: packer.place(flat.circleFlags),
    circleType: packer.place(flat.circleType),
    textX: packer.place(flat.textX),
    textY: packer.place(flat.textY),
    textDirX: packer.place(flat.textDirX),
    textDirY: packer.place(flat.textDirY),
    textHeight: packer.place(flat.textHeight),
    textTargetPx: packer.place(flat.textTargetPx),
    textColor: packer.place(flat.textColor),
    textOwner: packer.place(flat.textOwner),
    textWorldY: packer.place(flat.textWorldY),
    textType: packer.place(flat.textType),
    fillPoints: packer.place(flat.fillPoints),
    fillPointStart: packer.place(flat.fillPointStart),
    fillHoles: packer.place(flat.fillHoles),
    fillHoleStart: packer.place(flat.fillHoleStart),
    fillColor: packer.place(flat.fillColor),
    fillHatch: packer.place(flat.fillHatch),
    fillOwner: packer.place(flat.fillOwner),
    fillGeometryItem: packer.place(flat.fillGeometryItem),
    fillWorldY: packer.place(flat.fillWorldY),
    fillFlags: packer.place(flat.fillFlags),
    ...(flat.fillBackground && { fillBackground: packer.place(flat.fillBackground) }),
    fillType: packer.place(flat.fillType),
  };
}

export function unpackFlatSymbolic(
  buffer: ArrayBuffer,
  payloadStart: number,
  payloadBytes: number,
  s: SerializedFlatSymbolic,
): FlatSymbolic | null {
  if (!Array.isArray(s.typeNames) || !Array.isArray(s.textContent) || !Array.isArray(s.textAlignment)) return null;
  const f32 = (r: PayloadRef): Float32Array | null =>
    validPayloadRef(r, payloadBytes, 4) ? new Float32Array(buffer, payloadStart + r[0], r[1] / 4) : null;
  const u32 = (r: PayloadRef): Uint32Array | null =>
    validPayloadRef(r, payloadBytes, 4) ? new Uint32Array(buffer, payloadStart + r[0], r[1] / 4) : null;
  const u16 = (r: PayloadRef): Uint16Array | null =>
    validPayloadRef(r, payloadBytes, 2) ? new Uint16Array(buffer, payloadStart + r[0], r[1] / 2) : null;
  const u8 = (r: PayloadRef): Uint8Array | null =>
    validPayloadRef(r, payloadBytes, 1) ? new Uint8Array(buffer, payloadStart + r[0], r[1]) : null;

  const polyPoints = f32(s.polyPoints), polyStart = u32(s.polyStart), polyOwner = u32(s.polyOwner),
    polyWorldY = f32(s.polyWorldY), polyFlags = u8(s.polyFlags), polyType = u16(s.polyType),
    circleCenterX = f32(s.circleCenterX), circleCenterY = f32(s.circleCenterY), circleRadius = f32(s.circleRadius),
    circleStartAngle = f32(s.circleStartAngle), circleEndAngle = f32(s.circleEndAngle),
    circleOwner = u32(s.circleOwner), circleWorldY = f32(s.circleWorldY), circleFlags = u8(s.circleFlags), circleType = u16(s.circleType),
    textX = f32(s.textX), textY = f32(s.textY), textDirX = f32(s.textDirX), textDirY = f32(s.textDirY),
    textHeight = f32(s.textHeight), textTargetPx = f32(s.textTargetPx), textColor = f32(s.textColor),
    textOwner = u32(s.textOwner), textWorldY = f32(s.textWorldY), textType = u16(s.textType),
    fillPoints = f32(s.fillPoints), fillPointStart = u32(s.fillPointStart), fillHoles = u32(s.fillHoles),
    fillHoleStart = u32(s.fillHoleStart), fillColor = f32(s.fillColor), fillHatch = f32(s.fillHatch),
    fillOwner = u32(s.fillOwner), fillGeometryItem = u32(s.fillGeometryItem), fillWorldY = f32(s.fillWorldY),
    fillFlags = u8(s.fillFlags), fillType = u16(s.fillType);
  const fillBackground = s.fillBackground === undefined ? undefined : f32(s.fillBackground);

  if (
    !polyPoints || !polyStart || !polyOwner || !polyWorldY || !polyFlags || !polyType
    || !circleCenterX || !circleCenterY || !circleRadius || !circleStartAngle || !circleEndAngle
    || !circleOwner || !circleWorldY || !circleFlags || !circleType
    || !textX || !textY || !textDirX || !textDirY || !textHeight || !textTargetPx || !textColor
    || !textOwner || !textWorldY || !textType
    || !fillPoints || !fillPointStart || !fillHoles || !fillHoleStart || !fillColor || !fillHatch
    || !fillOwner || !fillGeometryItem || !fillWorldY || !fillFlags || !fillType
    || (s.fillBackground !== undefined && fillBackground?.length !== fillOwner.length * 4)
  ) return null;

  return {
    typeNames: s.typeNames,
    textContent: s.textContent,
    textAlignment: s.textAlignment,
    polyPoints, polyStart, polyOwner, polyWorldY, polyFlags, polyType,
    circleCenterX, circleCenterY, circleRadius, circleStartAngle, circleEndAngle,
    circleOwner, circleWorldY, circleFlags, circleType,
    textX, textY, textDirX, textDirY, textHeight, textTargetPx, textColor, textOwner, textWorldY, textType,
    fillPoints, fillPointStart, fillHoles, fillHoleStart, fillColor, fillHatch,
    fillOwner, fillGeometryItem, fillWorldY, fillFlags, fillType,
    ...(fillBackground && { fillBackground }),
  };
}
