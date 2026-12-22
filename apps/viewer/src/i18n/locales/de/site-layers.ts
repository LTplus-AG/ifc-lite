/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export const siteLayersDe = {
  "siteContext.workspace.close": "Standortfenster schließen",
  "siteContext.worldwide.confirmHeight": "{crs} deklarieren",
  "siteContext.worldwide.confirmHeightHint": "Nur wenn die Höhen des Modells bereits diesen Bezug verwenden. Es wird nichts umgerechnet.",
  "siteContext.worldwide.sourceHeightsEmptyHint": "Es wurden keine 3D-Gebäude geladen, da hier Quellhöhen fehlen. Geschätztes 3D oder Flaches 2D wählen, um Grundrisse explizit zu laden.",
  "siteContext.worldwide.sourceHeightsKeptPreviousHint": "Bisherige Gebäude bleiben geladen, da hier Quellhöhen fehlen. Geschätztes 3D oder Flaches 2D wählen, um sie explizit zu ersetzen.",
  "siteContext.worldwide.tryEstimated3d": "Geschätztes 3D laden",
  "siteContext.worldwide.tryFlat2d": "Flaches 2D laden",
  "siteContext.worldwide.hideContextBuilding": "Umgebungsgebäude ausblenden",
  "siteContext.worldwide.hideContextBuildingHint": "Überlappendes Umgebungsgebäude in 3D auswählen und in den Eigenschaften ausblenden.",
  "siteContext.worldwide.restoreContextBuildings": "Ausgeblendete Umgebungsgebäude einblenden ({count})",
  "siteContext.coverage.title": "Regionale Abdeckung",
  "siteContext.coverage.intro": "Regionen mit eigenen Detaildaten. Dafür braucht das Modell den angegebenen Höhenbezug; überall sonst gelten die weltweiten Ebenen.",
  "siteContext.coverage.region.switzerland": "Schweiz",
  "siteContext.coverage.region.amsterdam": "Amsterdam (Niederlande)",
  "siteContext.coverage.region.london": "London (England)",
  "siteContext.coverage.region.paris": "Paris (Festland-Frankreich)",
  "siteContext.coverage.region.berlin": "Berlin (Deutschland)",
  "siteContext.coverage.region.helsinki": "Helsinki (Finnland)",
  "siteContext.coverage.region.global": "Weltweit",
} as const;
