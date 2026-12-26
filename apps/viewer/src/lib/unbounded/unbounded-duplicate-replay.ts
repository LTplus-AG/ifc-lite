/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { OpfsDirLike } from './opfs-storage-host.js';
import { hasUnresolvedDuplicates, writeShadowedRecords } from './duplicate-records.js';
import { UnusableLengthUnitError } from './length-unit-refusal.js';
import { ReplayUnitBudgetError } from './replay-unit-decode.js';
import { SHADOWED_RECORDS_NAME, ShadowedRecordMask } from './shadowed-record-file.js';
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
  let openedDir: OpfsDirLike | undefined;
  const projectIds = new Set<number>();
  let first: ScanCompletePayload | undefined = await consume(scanFile(file, frame, maxBlocks, undefined, projectIds));
  let shadowedRecords: File | undefined;
  if (!first.blocks.disjoint || first.joinedBlocks) {
    const read = fileReader(file, onDuplicateRead);
    let dir: OpfsDirLike;
    try {
      dir = await openDirectory();
    } catch (error) {
      return keepInitialScan(first, frame, undefined, read, '[unbounded-scan] could not open OPFS folder for duplicate replay:', error);
    }
    openedDir = dir;
    let sourceReadFailure: { error: unknown } | undefined;
    const checkedRead: typeof read = async (start, end) => {
      try {
        return await read(start, end);
      } catch (error) {
        sourceReadFailure ??= { error };
        throw error;
      }
    };
    try {
      shadowedRecords = await writeShadowedRecords(dir, first.blocks, checkedRead, first.joinedBlocks);
    } catch (error) {
      if (sourceReadFailure) throw sourceReadFailure.error;
      return keepInitialScan(first, frame, openedDir, read, '[unbounded-scan] failed to write duplicate mask; keeping initial scan:', error);
    }
  }
  if (!shadowedRecords) {
    if (frame.lengthUnitRefused) throw new UnusableLengthUnitError();
    return first;
  }
  const mask = new ShadowedRecordMask(shadowedRecords, file.size);
  let resolvedUnits: Awaited<ReturnType<typeof replayUnits>>;
  try {
    resolvedUnits = await replayUnits(file, mask, first.blocks, projectIds, onDuplicateRead);
  } catch (error) {
    if (!(error instanceof ReplayUnitBudgetError)) throw error;
    console.warn('[unbounded-scan] replay unit search exceeded read budget; keeping initial scan:', error);
    try {
      await openedDir?.removeEntry(SHADOWED_RECORDS_NAME);
    } catch (cleanupError) {
      console.warn('[unbounded-scan] failed to remove unused shadowed records:', cleanupError);
    }
    if (frame.lengthUnitRefused) throw new UnusableLengthUnitError();
    return { ...first, unresolvedDuplicates: true };
  }
  const { lengthUnitRefused, ...units } = resolvedUnits;
  if (lengthUnitRefused) throw new UnusableLengthUnitError();
  await resetTentativeIndex();
  const { stripeHashes } = first;
  first = undefined;
  const result = await consume(scanFile(file, { ...frame, lengthScale: units.lengthScale }, maxBlocks, mask));
  if (result.stripeHashes.some((hash, i) => hash !== stripeHashes[i])) {
    throw new Error('IFC file changed during duplicate replay');
  }
  return { ...result, shadowedRecords, replayUnits: units };
}

async function keepInitialScan(
  first: ScanCompletePayload,
  frame: ScanFrame,
  openedDir: OpfsDirLike | undefined,
  read: ReturnType<typeof fileReader>,
  reason: string,
  error: unknown,
): Promise<ScanCompletePayload> {
  console.warn(reason, error);
  try {
    await openedDir?.removeEntry(SHADOWED_RECORDS_NAME);
  } catch (cleanupError) {
    console.warn('[unbounded-scan] failed to remove unused shadowed records:', cleanupError);
  }
  const unresolved = await hasUnresolvedDuplicates(first.blocks, read, first.joinedBlocks);
  if (frame.lengthUnitRefused) throw new UnusableLengthUnitError();
  return unresolved ? { ...first, unresolvedDuplicates: true } : first;
}
