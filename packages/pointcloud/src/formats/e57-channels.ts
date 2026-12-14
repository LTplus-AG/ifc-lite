/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * E57 prototype field resolution and per-channel binary stream decoders
 * (cartesian, RGB colour, intensity, classification, and bit-packed
 * ScaledInteger helpers).
 */

import { findField, type PrototypeField } from './e57-xml.js';

/**
 * Resolved prototype field set for one scan: the cartesian axes (always
 * present, validated) plus the optional colour / intensity /
 * classification channels and the predicates that decide which output
 * buffers to allocate. Shared by the whole-file (`decodeE57Scan`) and
 * the streaming (`E57StreamingSource`) decoders so both agree on which
 * channels a scan carries.
 */
export interface ScanFieldSet {
  xField: PrototypeField;
  yField: PrototypeField;
  zField: PrototypeField;
  rField?: PrototypeField;
  gField?: PrototypeField;
  bField?: PrototypeField;
  /** colorRed/Green/Blue all present → emit a colours buffer. */
  hasRgb: boolean;
  iField?: PrototypeField;
  /** intensity present (any supported kind) → emit an intensities buffer. */
  hasIntensity: boolean;
  cField?: PrototypeField;
  /** classification present as Integer/ScaledInteger → emit a class buffer. */
  hasClassification: boolean;
}

/**
 * Validate + resolve a scan's prototype into a `ScanFieldSet`. Throws on
 * a missing or plain-Integer cartesian axis (only Float / ScaledInteger
 * cartesian is supported — see the inline note below).
 */
export function resolveScanFields(prototype: PrototypeField[]): ScanFieldSet {
  const xField = findField(prototype, 'cartesianX');
  const yField = findField(prototype, 'cartesianY');
  const zField = findField(prototype, 'cartesianZ');
  if (!xField || !yField || !zField) {
    throw new Error('E57: prototype missing cartesianX/Y/Z');
  }
  for (const f of [xField, yField, zField]) {
    if (f.kind === 'Integer') {
      // Plain integer cartesian coords don't appear in any real exporter
      // we've seen — the spec uses ScaledInteger when the cartesian is
      // integer-quantised. Fail clearly rather than silently producing
      // unscaled metres (or whatever the integer happens to be).
      throw new Error(
        `E57: cartesian${f.name.slice(-1)} encoded as plain Integer (only Float / ScaledInteger supported)`,
      );
    }
  }
  const rField = findField(prototype, 'colorRed');
  const gField = findField(prototype, 'colorGreen');
  const bField = findField(prototype, 'colorBlue');
  const hasRgb = !!(rField && gField && bField);
  const iField = findField(prototype, 'intensity');
  // Classification: not in the standard ASTM E2807 prototype, but
  // some exporters (CloudCompare, custom LIDAR pipelines) add a
  // `classification` Integer / ScaledInteger field. We honour it
  // when present so the splat shader's classification colour mode
  // works on those files. Stock Faro / Leica scans don't carry it
  // — that's why classification mode shows everything as class 0
  // (the spec maps that to "Created, never classified").
  const cField = findField(prototype, 'classification');
  return {
    xField, yField, zField,
    rField, gField, bField, hasRgb,
    // Any supported intensity kind (Float / Integer / ScaledInteger).
    iField,
    hasIntensity: !!iField && (iField.kind === 'Float' || iField.kind === 'Integer' || iField.kind === 'ScaledInteger'),
    cField,
    hasClassification: !!cField && (cField.kind === 'Integer' || cField.kind === 'ScaledInteger'),
  };
}

export function writeColorChannel(
  view: DataView,
  start: number,
  field: PrototypeField,
  colors: Float32Array,
  written: number,
  take: number,
  channelOffset: 0 | 1 | 2,
  bytes: Uint8Array,
): void {
  if (field.kind === 'Float') {
    const stride = field.precision === 'single' ? 4 : 8;
    for (let i = 0; i < take; i++) {
      const v = stride === 4 ? view.getFloat32(start + i * stride, true) : view.getFloat64(start + i * stride, true);
      colors[(written + i) * 3 + channelOffset] = clamp01(v);
    }
  } else if (field.kind === 'Integer') {
    // Pick element width from the declared range. E57 producers use
    // either u8 (0..255 — most common) or u16 (0..65535). Both
    // appear in real files; assuming u8 distorts u16-encoded colors.
    const { min, max } = requireRange(field, 'colour');
    const span = max - min;
    const inv = span > 0 ? 1 / span : 1;
    const widest = Math.max(Math.abs(min), Math.abs(max));
    const stride = widest > 255 ? 2 : 1;
    const signed = min < 0;
    for (let i = 0; i < take; i++) {
      const off = start + i * stride;
      const raw = stride === 2
        ? (signed ? view.getInt16(off, true) : view.getUint16(off, true))
        : (signed ? view.getInt8(off) : view.getUint8(off));
      colors[(written + i) * 3 + channelOffset] = clamp01((raw - min) * inv);
    }
  } else {
    // ScaledInteger colour: bit-packed integer normalised by the
    // declared min/max range. The "scale + offset" prototype attrs
    // still apply per spec but for colour they always normalise to
    // the declared range, so we just remap [minimum, maximum] → [0, 1]
    // like Integer colour does.
    const { min, max } = requireRange(field, 'colour');
    const span = max - min;
    const inv = span > 0 ? 1 / span : 1;
    const bitsPerRecord = scaledIntegerBitsPerRecord(field);
    const startBit = start * 8;
    for (let i = 0; i < take; i++) {
      const raw = readBitsLE(bytes, startBit + i * bitsPerRecord, bitsPerRecord);
      colors[(written + i) * 3 + channelOffset] = clamp01(raw * inv);
    }
  }
}

/**
 * Read N points from a cartesian (X / Y / Z) bytestream into the
 * positions array. Float: straight DataView reads; ScaledInteger:
 * bit-pack walk plus per-record `(raw + minimum) * scale + offset`.
 *
 * `axis` selects which of the three position slots to write to
 * (0 = X, 1 = Y, 2 = Z).
 */
export function readCartesianStream(
  bytes: Uint8Array,
  view: DataView,
  field: PrototypeField,
  start: number,
  positions: Float32Array,
  written: number,
  take: number,
  axis: 0 | 1 | 2,
  /** Subtracted in f64 immediately before the narrowing write to
   *  `positions` (a Float32Array) — see `decodeE57Packet`'s originOffset
   *  doc. Defaults to 0, preserving prior behaviour byte-for-byte. */
  axisOffset: number = 0,
): void {
  if (field.kind === 'Float') {
    const stride = field.precision === 'single' ? 4 : 8;
    if (stride === 4) {
      for (let i = 0; i < take; i++) {
        positions[(written + i) * 3 + axis] = view.getFloat32(start + i * stride, true) - axisOffset;
      }
    } else {
      for (let i = 0; i < take; i++) {
        positions[(written + i) * 3 + axis] = view.getFloat64(start + i * stride, true) - axisOffset;
      }
    }
    return;
  }
  // ScaledInteger: stream stores `raw_int = (value - minimum)` as
  // an unsigned bit-pack; decoded float = (raw_int + minimum) * scale + offset.
  const bitsPerRecord = scaledIntegerBitsPerRecord(field);
  const { min: minimum } = requireRange(field, 'cartesian');
  const scale = field.scale ?? 1;
  const offset = field.offset ?? 0;
  const startBit = start * 8;
  for (let i = 0; i < take; i++) {
    const raw = readBitsLE(bytes, startBit + i * bitsPerRecord, bitsPerRecord);
    positions[(written + i) * 3 + axis] = (raw + minimum) * scale + offset - axisOffset;
  }
}

/**
 * Read N intensity samples from a bytestream and normalise to u16.
 * Handles Float, Integer, and ScaledInteger kinds.
 */
export function readIntensityStream(
  bytes: Uint8Array,
  view: DataView,
  field: PrototypeField,
  start: number,
  intensities: Uint16Array,
  written: number,
  take: number,
): void {
  if (field.kind === 'Float') {
    const stride = field.precision === 'single' ? 4 : 8;
    for (let i = 0; i < take; i++) {
      const v = stride === 4 ? view.getFloat32(start + i * stride, true) : view.getFloat64(start + i * stride, true);
      intensities[written + i] = Math.min(65535, Math.max(0, Math.round(v * 65535)));
    }
    return;
  }
  if (field.kind === 'Integer') {
    const { min, max } = requireRange(field, 'intensity');
    const span = max - min;
    const inv = span > 0 ? 1 / span : 1;
    const widest = Math.max(Math.abs(min), Math.abs(max));
    const stride = widest > 255 ? 2 : 1;
    const signed = min < 0;
    for (let i = 0; i < take; i++) {
      const off = start + i * stride;
      const raw = stride === 2
        ? (signed ? view.getInt16(off, true) : view.getUint16(off, true))
        : (signed ? view.getInt8(off) : view.getUint8(off));
      const norm = (raw - min) * inv;
      intensities[written + i] = Math.min(65535, Math.max(0, Math.round(norm * 65535)));
    }
    return;
  }
  // ScaledInteger intensity: range-remap from the bit-pack walk.
  const bitsPerRecord = scaledIntegerBitsPerRecord(field);
  const { min: minimum, max: maximum } = requireRange(field, 'intensity');
  const span = maximum - minimum;
  const inv = span > 0 ? 1 / span : 1;
  const startBit = start * 8;
  for (let i = 0; i < take; i++) {
    const raw = readBitsLE(bytes, startBit + i * bitsPerRecord, bitsPerRecord);
    intensities[written + i] = Math.min(65535, Math.max(0, Math.round(raw * inv * 65535)));
  }
}

/** minimum/maximum have no valid default (E57 spec §6.3.4) — refuse rather than guessing 0. */
function requireRange(field: PrototypeField, context: string): { min: number; max: number } {
  if (field.minimum === undefined || field.maximum === undefined) {
    throw new Error(`E57: ${field.kind} field "${field.name}" (${context}) is missing minimum/maximum — required by the E57 spec (ASTM E2807 §6.3.4)`);
  }
  return { min: field.minimum, max: field.maximum };
}

/**
 * E57 §6.3.4: bitsPerRecord = ceil(log2(maximum - minimum + 1)).
 * Caps at 53 bits (Number-precision limit). Real exporters top out
 * around 32 bits.
 */
function scaledIntegerBitsPerRecord(field: PrototypeField): number {
  const { min, max } = requireRange(field, 'ScaledInteger bit-width');
  const span = Math.max(0, max - min);
  if (span === 0) return 1;
  const bits = Math.ceil(Math.log2(span + 1));
  if (bits > 53) {
    throw new Error(
      `E57: ScaledInteger field "${field.name}" needs ${bits} bits — exceeds the 53-bit Number-precision limit`,
    );
  }
  return Math.max(1, bits);
}

/** Float / Integer / ScaledInteger → max points that fit in `lengthBytes`. */
export function floatOrSiPointCapacity(field: PrototypeField, lengthBytes: number): number {
  if (field.kind === 'Float') {
    const byteSize = field.precision === 'single' ? 4 : 8;
    return Math.floor(lengthBytes / byteSize);
  }
  if (field.kind === 'ScaledInteger') {
    const bits = scaledIntegerBitsPerRecord(field);
    return Math.floor((lengthBytes * 8) / bits);
  }
  // Integer: same width selection as writeColorChannel.
  const { min, max } = requireRange(field, 'Integer capacity');
  const widest = Math.max(Math.abs(min), Math.abs(max));
  const byteSize = widest > 255 ? 2 : 1;
  return Math.floor(lengthBytes / byteSize);
}

/**
 * Read `bitsPerRecord` bits starting at `bitOffset` from `bytes`,
 * LSB-first within each byte (E57 spec convention). Uses
 * `Math.pow(2, n)` instead of `<< n` to keep precision up to 53 bits.
 */
function readBitsLE(bytes: Uint8Array, bitOffset: number, bitsPerRecord: number): number {
  let value = 0;
  let bitsRead = 0;
  let cur = bitOffset >>> 3;
  let inByte = bitOffset & 7;
  while (bitsRead < bitsPerRecord) {
    const avail = 8 - inByte;
    const take = Math.min(avail, bitsPerRecord - bitsRead);
    const mask = (1 << take) - 1;
    const piece = (bytes[cur] >>> inByte) & mask;
    value += piece * Math.pow(2, bitsRead);
    bitsRead += take;
    inByte = 0;
    cur++;
  }
  return value;
}

/**
 * Read N classification samples from a bytestream into a Uint8Array.
 * Handles the two encodings real exporters use: plain Integer (u8 /
 * u16 picked from declared range) and ScaledInteger (bit-packed).
 * Values are clamped into the u8 range — ASPRS LAS 1.4 only defines
 * up to class 18, so >255 is meaningless but we don't error on it.
 */
export function readClassificationStream(
  bytes: Uint8Array,
  view: DataView,
  field: PrototypeField,
  start: number,
  classifications: Uint8Array,
  written: number,
  take: number,
): void {
  if (field.kind === 'Integer') {
    const { min, max } = requireRange(field, 'classification');
    const widest = Math.max(Math.abs(min), Math.abs(max));
    const stride = widest > 255 ? 2 : 1;
    const signed = min < 0;
    for (let i = 0; i < take; i++) {
      const off = start + i * stride;
      const raw = stride === 2
        ? (signed ? view.getInt16(off, true) : view.getUint16(off, true))
        : (signed ? view.getInt8(off) : view.getUint8(off));
      // Class IDs are absolute labels (ASPRS LAS 1.4 0..31), not
      // range-normalised offsets. The raw byte IS the class — don't
      // subtract `minimum`. Mirrors the ScaledInteger branch below
      // which uses `raw + minimum` to recover the original value.
      classifications[written + i] = Math.max(0, Math.min(255, raw));
    }
    return;
  }
  // ScaledInteger: classification is conceptually an integer but
  // some exporters declare a scale anyway. Reader the raw bits and
  // ignore scale/offset (no real meaning for class IDs).
  const bitsPerRecord = scaledIntegerBitsPerRecord(field);
  const { min: minimum } = requireRange(field, 'classification');
  const startBit = start * 8;
  for (let i = 0; i < take; i++) {
    const raw = readBitsLE(bytes, startBit + i * bitsPerRecord, bitsPerRecord);
    classifications[written + i] = Math.max(0, Math.min(255, raw + minimum));
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
