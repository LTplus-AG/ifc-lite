/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Translated texts for what the USDZ exporter reports.
 *
 * `@ifc-lite/export` is shared with the CLI and writes its warnings and errors
 * in English. Errors are matched by code. Warnings have no code, so known
 * wording is translated; any other warning is passed through verbatim and
 * never dropped.
 */
import { UsdzExportError, type UsdzExportErrorCode } from '@ifc-lite/export';
import { resolve as t } from '@/i18n/registry';
import type { TranslationKey } from '@/i18n';

const WARNINGS: ReadonlyArray<[RegExp, (match: RegExpExecArray) => string]> = [
  [/^Skipped mesh #(\d+) containing non-finite vertices/, (m) => t('geometryExport.usd.warnElementSkipped', { id: m[1] })],
];

export function translateUsdzWarnings(warnings: readonly string[]): string[] {
  return warnings.map((warning) => {
    for (const [pattern, text] of WARNINGS) {
      const match = pattern.exec(warning);
      if (match) return text(match);
    }
    return warning;
  });
}

const ERRORS: Record<UsdzExportErrorCode, TranslationKey> = {
  NO_RENDER_GEOMETRY: 'geometryExport.usd.errorNoGeometry',
  LIMIT_EXCEEDED: 'geometryExport.usd.errorTooLarge',
  INVALID_TEXTURE: 'geometryExport.usd.errorTexture',
  UNSAFE_TEXTURE_PATH: 'geometryExport.usd.errorTexturePath',
  INVALID_OPTION: 'geometryExport.usd.errorInternal',
  INVALID_ARCHIVE: 'geometryExport.usd.errorInternal',
};

/** What went wrong and what to do about it, or null when the error is not a typed USDZ refusal. */
export function usdzRefusalReason(error: unknown): string | null {
  if (!(error instanceof UsdzExportError)) return null;
  const key = ERRORS[error.code];
  const isTexture = error.code === 'INVALID_TEXTURE' || error.code === 'UNSAFE_TEXTURE_PATH';
  const detail = (isTexture ? /"([^"]+)"/.exec(error.message)?.[1] : undefined) ?? error.message;
  return t(key, { detail });
}
