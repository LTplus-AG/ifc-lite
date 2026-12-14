/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SourceFile, SourceTag } from '@ifc-lite/plugin-api';
import { tryWrite } from './localStorageWrite';

const DOWNLOADED_FILES_KEY = 'ifc-lite-downloaded-source-files';

export interface DownloadedSourceFileRecord {
  readonly providerId: string;
  readonly projectId: string;
  readonly containerId: string;
  readonly fileId: string;
  readonly name: string;
  readonly loadedRevisionId: string;
  readonly sizeBytes?: number;
  readonly loadedAt: number;
}

export type DownloadedSourceFileStatus =
  | 'never-loaded'
  | 'loaded-current'
  | 'update-available';

function makeDownloadedSourceFileKey(providerId: string, projectId: string, containerId: string, fileId: string): string {
  return JSON.stringify([providerId, projectId, containerId, fileId]);
}

export function loadDownloadedSourceFileRecords(): Map<string, DownloadedSourceFileRecord> {
  try {
    const raw = localStorage.getItem(DOWNLOADED_FILES_KEY);
    if (!raw) return new Map();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Map();
    const entries = parsed.flatMap((entry) => {
      const record = entry as Partial<DownloadedSourceFileRecord>;
      if (
        typeof record.providerId !== 'string' ||
        typeof record.projectId !== 'string' ||
        typeof record.fileId !== 'string' ||
        typeof record.containerId !== 'string' ||
        typeof record.name !== 'string' ||
        typeof record.loadedRevisionId !== 'string' ||
        typeof record.loadedAt !== 'number'
      ) {
        return [];
      }
      return [[
        makeDownloadedSourceFileKey(record.providerId, record.projectId, record.containerId, record.fileId),
        {
          providerId: record.providerId,
          projectId: record.projectId,
          containerId: record.containerId,
          fileId: record.fileId,
          name: record.name,
          loadedRevisionId: record.loadedRevisionId,
          sizeBytes: record.sizeBytes,
          loadedAt: record.loadedAt,
        } satisfies DownloadedSourceFileRecord,
      ] as const];
    });
    return new Map(entries);
  } catch (err) {
    console.warn('Failed to parse downloaded source file records', err);
    return new Map();
  }
}

export function saveDownloadedSourceFileRecords(
  records: ReadonlyMap<string, DownloadedSourceFileRecord>,
): void {
  tryWrite(
    DOWNLOADED_FILES_KEY,
    JSON.stringify([...records.values()]),
    'downloaded source-file records',
  );
}

export function recordDownloadedSourceFile(
  tag: SourceTag,
  sourceFile: SourceFile,
): DownloadedSourceFileRecord {
  const records = loadDownloadedSourceFileRecords();
  const record: DownloadedSourceFileRecord = {
    providerId: tag.provider,
    projectId: tag.projectId,
    containerId: sourceFile.containerId,
    fileId: sourceFile.id,
    name: sourceFile.name,
    loadedRevisionId: tag.revisionId,
    sizeBytes: sourceFile.sizeBytes,
    loadedAt: tag.loadedAt,
  };
  records.set(
    makeDownloadedSourceFileKey(tag.provider, tag.projectId, sourceFile.containerId, sourceFile.id),
    record,
  );
  saveDownloadedSourceFileRecords(records);
  return record;
}

export function getDownloadedSourceFileRecord(
  records: ReadonlyMap<string, DownloadedSourceFileRecord>,
  providerId: string,
  projectId: string,
  file: Pick<SourceFile, 'containerId' | 'id'>,
): DownloadedSourceFileRecord | undefined {
  return records.get(makeDownloadedSourceFileKey(providerId, projectId, file.containerId, file.id));
}

export function getDownloadedSourceFileStatus(
  file: SourceFile,
  record?: DownloadedSourceFileRecord,
): DownloadedSourceFileStatus {
  if (!record) return 'never-loaded';
  return record.loadedRevisionId === file.currentRevisionId
    ? 'loaded-current'
    : 'update-available';
}
