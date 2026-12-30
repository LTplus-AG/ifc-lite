/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * Translated texts for what the Radiance exporter reports.
 *
 * `@ifc-lite/export` is shared with the CLI and writes its warnings and errors
 * in English. Errors are matched by code. Warnings have no code, so they are
 * matched by their wording; one that matches nothing is shown as it is, never
 * dropped. The dialog tests run the real exporter, so a reworded warning fails
 * there.
 */
import { RADIANCE_DEFAULTS, RadianceExportError, type RadianceExportErrorCode } from '@ifc-lite/export';
import { getLocale, resolve as t } from '@/i18n/registry';
import type { TranslationKey } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';

const degrees = (value: string | number) =>
  formatLocaleNumber(getLocale(), Number(value), { maximumFractionDigits: 4 });

const WARNINGS: ReadonlyArray<[RegExp, (match: RegExpExecArray) => string]> = [
  [/^No IfcSite RefLatitude\/RefLongitude/, () => t('geometryExport.daylight.warnDefaultPlace', {
    latitude: degrees(RADIANCE_DEFAULTS.latitude), longitude: degrees(RADIANCE_DEFAULTS.longitude),
  })],
  [/^Sun is below the horizon \(altitude (-?[\d.]+) deg\)/, (m) => t('geometryExport.daylight.warnSunBelowHorizon', { altitude: degrees(m[1]) })],
  [/^Sun altitude (-?[\d.]+) deg is outside the (-?[\d.]+) to (-?[\d.]+) deg range/, (m) => t('geometryExport.daylight.warnSunRange', {
    altitude: degrees(m[1]), min: degrees(m[2]), max: degrees(m[3]),
  })],
  [/^IfcSpace #(\d+) has degenerate geometry/, (m) => t('geometryExport.daylight.warnSpaceWithoutGrid', { id: m[1] })],
  [/^IfcSpace #(\d+) had no horizontal floor faces/, (m) => t('geometryExport.daylight.warnSpaceBounds', { id: m[1] })],
];

export function translateRadianceWarnings(warnings: readonly string[]): string[] {
  return warnings.map((warning) => {
    for (const [pattern, text] of WARNINGS) {
      const match = pattern.exec(warning);
      if (match) return text(match);
    }
    return warning;
  });
}

const ERRORS: Record<RadianceExportErrorCode, TranslationKey> = {
  NO_GEOMETRY: 'geometryExport.daylight.errorNoGeometry',
  LIMIT_EXCEEDED: 'geometryExport.daylight.errorTooLarge',
  INVALID_OPTION: 'geometryExport.daylight.errorInternal',
  INVALID_BUNDLE: 'geometryExport.daylight.errorInternal',
};

/** What went wrong and what to do about it, or null when the error is not a typed refusal of the Radiance exporter. */
export function radianceRefusalReason(error: unknown): string | null {
  if (!(error instanceof RadianceExportError)) return null;
  return t(ERRORS[error.code], { detail: error.message });
}
