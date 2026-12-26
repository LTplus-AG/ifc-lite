/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { OpfsDirLike } from './opfs-storage-host.js';
import { hasUnresolvedDuplicates, writeShadowedRecords } from './duplicate-records.js';
import { UnusableLengthUnitError } from './length-unit-refusal.js';
import { ShadowedRecordMask } from './shadowed-record-file.js';
import { fileReader, replayUnits, scanFile } from './unbounded-file-scan.js';
import type { ScanCompletePayload, ScanFrame } from './unbounded-scan-protocol.js';

export async function scanWithDuplicateReplay(
  file: File,
  frame: ScanFrame,
  openDirectory: () => Promise<OpfsDirLike>,
  consume: (scan: ReturnType<typeof scanFile>) => Promise<ScanCompletePayload>,
  resetTentativeIndex: () => Promise<void>,
  maxBlocks?: number,
  onDuplicateRead?: () => void,
): Promise<ScanCompletePayload> {
  const projectIds = new Set<number>();
  let first: ScanCompletePayload | undefined = await consume(scanFile(file, frame, maxBlocks, undefined, projectIds));
  let shadowedRecords: File | undefined;
  if (!first.blocks.disjoint || first.joinedBlocks) {
    const read = fileReader(file, onDuplicateRead);
    let dir: OpfsDirLike;
    try {
      dir = await openDirectory();
    } catch (error) {
      console.warn('[unbounded-scan] could not open OPFS folder for duplicate replay:', error);
      const unresolved = await hasUnresolvedDuplicates(first.blocks, read, first.joinedBlocks);
      if (frame.lengthUnitRefused) throw new UnusableLengthUnitError();
      return unresolved ? { ...first, unresolvedDuplicates: true } : first;
    }
    shadowedRecords = await writeShadowedRecords(dir, first.blocks, read, first.joinedBlocks);
  }
  if (!shadowedRecords) {
    if (frame.lengthUnitRefused) throw new UnusableLengthUnitError();
    return first;
  }
  await resetTentativeIndex();
  const mask = new ShadowedRecordMask(shadowedRecords, file.size);
  const { lengthUnitRefused, ...units } = await replayUnits(file, mask, first.blocks, projectIds);
  if (lengthUnitRefused) throw new UnusableLengthUnitError();
  const { stripeHashes } = first;
  first = undefined;
  const result = await consume(scanFile(file, { ...frame, lengthScale: units.lengthScale }, maxBlocks, mask));
  if (result.stripeHashes.some((hash, i) => hash !== stripeHashes[i])) {
    throw new Error('IFC file changed during duplicate replay');
  }
  return { ...result, shadowedRecords, replayUnits: units };
}
