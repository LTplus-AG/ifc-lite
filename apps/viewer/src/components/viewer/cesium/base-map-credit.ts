/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Base-map attribution that is on screen without a click. Cesium turns a plain
 * string `credit` into one with `showOnScreen: false`, which only appears in
 * the "Data attribution" popover.
 */

type CesiumModule = typeof import('cesium');

/** A credit drawn in the on-canvas attribution line, not only in the popover. */
export function onScreenCredit(C: CesiumModule, html: string): import('cesium').Credit {
  return new C.Credit(html, true);
}

export const creditLink = (href: string, text: string) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;

let ionLogo: import('cesium').Credit | undefined;

/** The mark CesiumJS shows is Cesium ion's, which is wrong on a globe that uses nothing of ion. */
export function setCesiumMark(C: CesiumModule, usesIon: boolean): void {
  ionLogo ??= C.CreditDisplay.cesiumCredit;
  C.CreditDisplay.cesiumCredit = usesIon ? ionLogo : onScreenCredit(C, creditLink('https://cesium.com/platform/cesiumjs/', 'CesiumJS'));
}

/**
 * The plain OpenStreetMap base map. `maximumLevel` 19 is OSM's deepest tile
 * zoom, so nothing 404s past it. The credit is explicit because Cesium's
 * default is the outdated "MapQuest … CC-BY-SA" string.
 */
export function createOsmBaseMap(C: CesiumModule): import('cesium').OpenStreetMapImageryProvider {
  return new C.OpenStreetMapImageryProvider({
    maximumLevel: 19,
    credit: onScreenCredit(
      C,
      `© ${creditLink('https://www.openstreetmap.org/copyright', 'OpenStreetMap')} contributors`,
    ),
  });
}
