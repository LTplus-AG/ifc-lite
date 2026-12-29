/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Why a large file cannot be streamed or a script not imported, for reasons of browser storage (#14777). */
export const storageRefusalsDe = {
  'storageRefusal.noWebGpu': 'WebGPU ist nicht verfügbar und wird zum Öffnen so großer Dateien benötigt',
  'storageRefusal.fileChanged': 'Die lokale IFC-Datei hat sich geändert. Der Index wird neu aufgebaut.',
  'storageRefusal.incompleteTile': 'Ein Teil des IFC-Modells ist unvollständig (Kachel {tile}). Fehlende Verweise: {references}, fehlende Elemente: {missing}, fehlgeschlagene Elemente: {failed}.',
  'storageRefusal.tileRefused': 'Ein Teil des IFC-Modells kann nicht angezeigt werden: Die Grafikkarte hat ihn nicht angenommen (Kachel {tile}).',
  'storageRefusal.scriptsUnreadable': 'Die gespeicherten Skripte sind nicht lesbar. Vor einer Reparatur des Browserspeichers die Skripte dieser Sitzung exportieren.',
  'storageRefusal.scriptsUnsupported': 'Die gespeicherten Skripte sind unvollständig oder haben ein nicht unterstütztes Format. Vor einer Reparatur des Speichers die Skripte dieser Sitzung exportieren.',
  'storageRefusal.scriptsDiffer': 'Die Skripte in diesem Tab weichen vom Browserspeicher ab. Zuerst die Skripte dieser Sitzung exportieren, dann vor dem Import die Seite neu laden.',
  'storageRefusal.scriptsUnsaved': 'Die Skripte dieser Sitzung sind nicht im Browser gespeichert. Vor dem Import speichern oder exportieren.',
  'storageRefusal.scriptsChanged': 'Die gespeicherten Skripte haben sich geändert, während diese Datei gelesen wurde. Die aktuelle Bibliothek prüfen und erneut versuchen.',
  'storageRefusal.scriptsLibraryFull': 'Die Bibliothek der gespeicherten Skripte ist voll.',
} as const;
