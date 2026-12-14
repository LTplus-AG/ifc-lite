/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parseE57FileHeader, physicalToLogical, readU64LE } from '../formats/e57-page.js';
import type { Data3DEntry } from '../formats/e57-xml.js';
import { extractWktCrsIdentifiers } from '@ifc-lite/geo/wkt';
import { BlobByteSource } from './blob-source.js';
import { readE57LogicalRange, throwIfAborted } from './e57-logical-range.js';
import type { PointSourceSpatialMetadata } from './types.js';

/** XML is control-plane metadata; a larger section is rejected before allocation. */
export const MAX_E57_XML_METADATA_BYTES = 16 << 20;

export function spatialMetadataFromE57Xml(xml: string): PointSourceSpatialMetadata | undefined {
  const text = /<\s*(?:\w+:)?coordinateMetadata\b[^>]*>([\s\S]*?)<\/\s*(?:\w+:)?coordinateMetadata\s*>/i.exec(xml)?.[1];
  if (!text) return undefined;
  return { ...extractWktCrsIdentifiers(text), wkt: text, provenance: 'E57 coordinateMetadata' };
}

function assertBoundedXml(xmlLength: number, logicalSize: number): void {
  if (!Number.isSafeInteger(xmlLength) || xmlLength < 0 || xmlLength > MAX_E57_XML_METADATA_BYTES) {
    throw new Error(`E57: XML metadata length ${xmlLength} exceeds ${MAX_E57_XML_METADATA_BYTES} byte safety limit`);
  }
  if (!Number.isSafeInteger(logicalSize) || logicalSize < 0 || xmlLength > logicalSize) {
    throw new Error('E57: XML metadata range exceeds declared logical file size');
  }
}

/** Read only the header and bounded XML metadata; no point packet is decoded. */
export async function inspectE57SpatialMetadata(blob: Blob, signal?: AbortSignal): Promise<PointSourceSpatialMetadata | undefined> {
  const bytes = new BlobByteSource(blob);
  throwIfAborted(signal);
  const headerBytes = await bytes.read(0, 64);
  throwIfAborted(signal);
  const header = parseE57FileHeader(headerBytes);
  if (header.pageSize <= 4) throw new Error(`E57: invalid pageSize ${header.pageSize}`);
  const logicalSize = header.fileLogicalSize > 0 ? header.fileLogicalSize : physicalToLogical(bytes.size, header.pageSize);
  assertBoundedXml(header.xmlLogicalLength, logicalSize);
  // `strict: true` — a short read here must surface as truncation, not as
  // "no CRS": see the cross-caller doc on `readE57LogicalRange`.
  const xml = await readE57LogicalRange(
    bytes, header.xmlLogicalOffset, header.xmlLogicalLength, header.pageSize, signal, { strict: true },
  );
  throwIfAborted(signal);
  return spatialMetadataFromE57Xml(new TextDecoder().decode(xml));
}

export function assertE57XmlMetadataBounds(xmlLength: number, logicalSize: number): void {
  assertBoundedXml(xmlLength, logicalSize);
}

/**
 * Resolve a scan's binary data offset by reading its 32-byte
 * CompressedVector section header (E57 §6.4.2). The XML's `fileOffset`
 * points at this section header, not the first DataPacket.
 */
export async function resolveE57ScanDataOffset(
  bytes: BlobByteSource,
  entry: Data3DEntry,
  pageSize: number,
  signal?: AbortSignal,
): Promise<number> {
  const sectionLogical = physicalToLogical(entry.binaryFileOffset, pageSize);
  const headerBytes = await readE57LogicalRange(bytes, sectionLogical, 32, pageSize);
  throwIfAborted(signal);
  if (headerBytes.length < 32) {
    throw new Error(
      `E57: CompressedVector section header at logical ${sectionLogical} runs past end of file`,
    );
  }
  const view = new DataView(headerBytes.buffer, headerBytes.byteOffset, headerBytes.byteLength);
  const sectionId = view.getUint8(0);
  if (sectionId !== 1) {
    throw new Error(
      `E57: expected CompressedVector section (id=1) at physical ${entry.binaryFileOffset}, got id=${sectionId}`,
    );
  }
  const dataPhysicalOffset = readU64LE(view, 16);
  return physicalToLogical(dataPhysicalOffset, pageSize);
}
