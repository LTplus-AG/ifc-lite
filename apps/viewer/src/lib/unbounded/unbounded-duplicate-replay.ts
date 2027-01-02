/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { OpfsDirLike } from './opfs-storage-host.js';
import { hasUnresolvedDuplicates, writeShadowedRecords } from './duplicate-records.js';
import { UnusableLengthUnitError } from './length-unit-refusal.js';
import { keepsOneUnit, unitsOfProjects } from './project-unit-plan.js';
import { ReplayUnitBudgetError } from './replay-unit-decode.js';
import { SHADOWED_RECORDS_NAME, ShadowedRecordMask } from './shadowed-record-file.js';
import { fileReader, originForUnits, replayUnits, scanFile } from './unbounded-file-scan.js';
import type { ScanCompletePayload, ScanFrame } from './unbounded-scan-protocol.js';

export async function scanWithDuplicateReplay(
  file: File,
  frame: ScanFrame,
  openDirectory: () => Promise<OpfsDirLike>,
  consume: (scan: ReturnType<typeof scanFile>) => Promise<ScanCompletePayload>,
  resetTentativeIndex: (projectUnits: boolean) => Promise<void>,
  maxBlocks?: number,
  onDuplicateRead?: () => void,
): Promise<ScanCompletePayload> {
  let openedDir: OpfsDirLike | undefined;
  const projectIds = new Set<number>();
  let first: ScanCompletePayload | undefined = await consume(scanFile(file, frame, maxBlocks, undefined, projectIds));
  // The spatial tree of a large file is cut short, and may lack some. The report on their units needs all.
  const several = projectIds.size > 1 && { projectIds: [...projectIds] };
  Object.assign(first, several);
  let shadowedRecords: File | undefined;
  if (!first.blocks.disjoint || first.joinedBlocks) {
    const read = fileReader(file, onDuplicateRead);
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
      openedDir = await openDirectory();
      shadowedRecords = await writeShadowedRecords(openedDir, first.blocks, checkedRead, first.joinedBlocks);
    } catch (error) {
      if (sourceReadFailure) throw sourceReadFailure.error;
      console.warn(openedDir
        ? '[unbounded-scan] failed to write duplicate mask; keeping initial scan:'
        : '[unbounded-scan] could not open OPFS folder for duplicate replay:', error);
      await removeUnusedMask(openedDir);
      if (await hasUnresolvedDuplicates(first.blocks, read, first.joinedBlocks)) {
        if (frame.lengthUnitRefused || frame.lengthUnitPending) throw new UnusableLengthUnitError();
        return { ...first, unresolvedDuplicates: true };
      }
    }
  }
  // A gap needs the same bounded index lookup and fresh spatial bins even when every record is unique.
  const again = Boolean(shadowedRecords || frame.lengthUnitPending);
  if (!again && frame.lengthUnitRefused) throw new UnusableLengthUnitError();
  // A file with one project ends here, without reading anything again.
  if (!again && projectIds.size < 2) return first;
  const mask = shadowedRecords ? new ShadowedRecordMask(shadowedRecords, file.size) : undefined;
  let resolvedUnits: Awaited<ReturnType<typeof replayUnits>>;
  try {
    resolvedUnits = await replayUnits(file, mask, first.blocks, projectIds, onDuplicateRead);
  } catch (error) {
    if (!(error instanceof ReplayUnitBudgetError)) throw error;
    if (!again) { keepsOneUnit(error); return first; }
    await removeUnusedMask(openedDir);
    if (frame.lengthUnitRefused || frame.lengthUnitPending) throw new UnusableLengthUnitError();
    console.warn('[unbounded-scan] replay unit search exceeded read budget; keeping initial scan:', error);
    return { ...first, unresolvedDuplicates: true };
  }
  const { lengthUnitRefused, lengthUnitPending, ...units } = resolvedUnits;
  // As when the scout finds the first project, which is only a matter of where in the file it stands.
  if (lengthUnitRefused || lengthUnitPending) throw new UnusableLengthUnitError();
  const projects = projectIds.size > 1
    ? await unitsOfProjects(file, frame, shadowedRecords, first.blocks, projectIds, units, onDuplicateRead) : undefined;
  if (!again && !projects) return first;
  const origin = projects && await originForUnits(file, mask, projects.products, units);
  await resetTentativeIndex(Boolean(projects));
  const { stripeHashes } = first;
  first = undefined;
  const result = await consume(scanFile(
    file, { ...frame, ...origin, lengthScale: units.lengthScale }, maxBlocks, mask, undefined, undefined, projects?.products));
  if (result.stripeHashes.some((hash, i) => hash !== stripeHashes[i])) {
    throw new Error('IFC file changed during duplicate replay');
  }
  return {
    ...result, ...several, shadowedRecords,
    replayUnits: { ...units, ...origin, ...(projects?.products && { projectUnits: projects.products.table() }) },
  };
}

async function removeUnusedMask(openedDir: OpfsDirLike | undefined): Promise<void> {
  try {
    await openedDir?.removeEntry(SHADOWED_RECORDS_NAME);
  } catch (cleanupError) {
    console.warn('[unbounded-scan] failed to remove unused shadowed records:', cleanupError);
  }
}
