/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Read-only notices and the WKT row for `GeoreferencingPanel`, extracted so
 * that file stays within its size budget.
 */

import { Globe } from 'lucide-react';
import type { GeoreferenceInfo } from '@ifc-lite/parser';
import { useTranslation } from '@/i18n';
import { GeorefRow } from './georef-rows';

/**
 * The exporter writes IfcProjectedCRS/IfcMapConversion edits only: an edit
 * beside an IfcRigidOperation would author a second coordinate operation on
 * the same context, and a renamed CRS would keep its IfcWellKnownText.
 */
export function isReadOnlyCoordinateOperation(georef: GeoreferenceInfo | null | undefined): boolean {
  return georef?.source === 'rigidOperation'
    // An ePSet_RigidOperation reports the ePSet source; its operation says what it is.
    || georef?.mapConversion?.operation === 'rigidOperation'
    || Boolean(georef?.projectedCRS?.wellKnownText);
}

/**
 * Whether the file is placed on an IfcGeographicCRS. Its position can be edited, its CRS fields cannot: the exporter
 * writes IfcProjectedCRS edits only, and an IfcGeographicCRS has no attribute for a height reference. Property sets
 * are left out: an edit there exports as a new IfcProjectedCRS that holds every field. Ask it of the file's own
 * reading; the merged one no longer says which CRS class it came from once the name is edited.
 */
export function isGeographicCrsRecord(georef: GeoreferenceInfo | null | undefined): boolean {
  return georef?.projectedCRS?.kind === 'geographic' && georef.source !== 'ePSetMapConversion';
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-3 py-1.5 flex items-center gap-2 border-b border-border">
      <Globe className="h-3 w-3 text-muted-foreground shrink-0" />
      <span className="text-xs text-muted-foreground">{children}</span>
    </div>
  );
}

/**
 * `schemaNotice`: only flag the legacy-site / unsupported-schema state when
 * there is nothing extractable to show. With a projectedCRS or mapConversion
 * (even partial) the data sections speak for themselves, and a schema notice
 * would contradict the live data the properties panel already renders.
 */
export function GeorefReadOnlyNotices({ georef, schemaNotice }: {
  georef: GeoreferenceInfo | null | undefined;
  schemaNotice: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      {schemaNotice && (
        <Notice>
          {georef?.source === 'siteLocation'
            ? t('properties.georef.legacySiteNotice')
            : t('properties.georef.unsupportedSchemaNotice')}
        </Notice>
      )}
      {isReadOnlyCoordinateOperation(georef) && <Notice>{t('properties.georef.coordinateOperationReadOnlyNotice')}</Notice>}
      {isGeographicCrsRecord(georef) && <Notice>{t('properties.georef.geographicCrsReadOnly')}</Notice>}
    </>
  );
}

/** `IfcWellKnownText` of the CRS: truncated in the row, in full behind a disclosure. */
export function WellKnownTextRow({ wkt }: { wkt: string | undefined }) {
  const { t } = useTranslation();
  if (!wkt) return null;
  if (wkt.length <= 96) return <GeorefRow label="WellKnownText" value={wkt} />;
  return (
    <>
      <GeorefRow label="WellKnownText" value={`${wkt.slice(0, 96)}…`} />
      <details className="px-3 py-1.5 text-xs">
        <summary className="cursor-pointer text-muted-foreground">{t('properties.georef.showFullWellKnownText')}</summary>
        <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-2xs text-foreground">{wkt}</pre>
      </details>
    </>
  );
}
