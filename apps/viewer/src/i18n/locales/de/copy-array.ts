/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Catalogue } from '../../registry';

export const copyArrayDe = {
  "commands.model.copy": "Ausgewählte Bauteile kopieren (Modellarbeitsbereich)",
  "commands.model.paste": "Kopierte Bauteile am Cursor einfügen (Modellarbeitsbereich).",
  "commands.model.pasteInPlace": "Kopierte Bauteile an Ort und Stelle im aktuellen Geschoss einfügen (Modellarbeitsbereich).",
  "commands.model.array": "Ausgewählte Bauteile in einer Reihe oder um einen Mittelpunkt wiederholen (Modellarbeitsbereich)",
  "copyArray.copied": {"one": "{countDisplay} Bauteil kopiert", "other": "{countDisplay} Bauteile kopiert"},
  "copyArray.cameFree": {"one": "{countDisplay} Kopie liegt auf keinem Rasterschnittpunkt und ist nicht mehr an das Raster gebunden", "other": "{countDisplay} Kopien liegen auf keinem Rasterschnittpunkt und sind nicht mehr an das Raster gebunden"},
  "copyArray.unattachedTops": {"one": "{countDisplay} Kopie behält ihre Höhe: Ihre Oberkante kann dem neuen Geschoss nicht folgen und ist nicht mehr gebunden", "other": "{countDisplay} Kopien behalten ihre Höhe: Ihre Oberkanten können dem neuen Geschoss nicht folgen und sind nicht mehr gebunden"},
  "copyArray.paste.label": "Einfügen",
  "copyArray.paste.hint": "Auf die Zielposition der Kopie klicken. Zum Einfügen in einem anderen Geschoss zuerst das Geschoss wechseln",
  "copyArray.paste.empty": "Es ist noch nichts kopiert: Zuerst Bauteile auswählen und kopieren",
  "copyArray.paste.stale": "Die kopierten Bauteile können nicht mehr kopiert werden: Erneut auswählen und kopieren",
  "copyArray.paste.otherModel": "Die kopierten Bauteile befinden sich in einem anderen Modell: Dort einfügen",
  "copyArray.tool.array": "Anordnung",
  "copyArray.blocked.array": "Zuerst die Bauteile auswählen, die wiederholt werden sollen",
  "copyArray.array.label": "Anordnung",
  "copyArray.array.noSelection": "Zuerst die Bauteile auswählen, die wiederholt werden sollen",
  "copyArray.array.refused": "Diese Bauteile können nicht wiederholt werden: Klicken, um den Grund zu sehen",
  "copyArray.array.linearStart": "Dort klicken, wo die Richtung beginnt",
  "copyArray.array.linearEnd": "Auf den Endpunkt klicken: Der Abstand entspricht einem Schritt (Abstand) oder der gesamten Anordnung (Einpassen)",
  "copyArray.array.polarCentre": "Auf den Mittelpunkt klicken, um den die Kopien gedreht werden",
  "copyArray.array.polarCommit": "Klicken oder Enter drücken, um die Kopien zu platzieren",
  "copyArray.field.count": "Anzahl",
  "copyArray.field.spacing": "Abstand",
  "copyArray.field.total": "Insgesamt",
  "copyArray.field.angle": "Winkel",
  "copyArray.mode.label": "Art der Anordnung",
  "copyArray.mode.linear": "Linear",
  "copyArray.mode.polar": "Polar",
  "copyArray.fit.label": "Was die Entfernung misst",
  "copyArray.fit.spacing": "Abstand",
  "copyArray.fit.fit": "Einpassen",
  "copyArray.fit.spacingTitle": "Der Abstand ist der Schritt von einer Kopie zur nächsten",
  "copyArray.fit.fitTitle": "Der Abstand umfasst die gesamte Anordnung",
} satisfies Catalogue;
