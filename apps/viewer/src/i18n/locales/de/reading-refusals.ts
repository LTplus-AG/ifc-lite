/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Why something typed or picked could not be read: selector text, document files, CSV rows (#14911). */
export const readingRefusalsDe = {
  // Several reasons in one sentence
  'readingRefusal.list': '{first}; {rest}',
  'readingRefusal.more': 'und {count} weitere',
  // Parts of a selector that make no filter rule (`lib/search/selector-to-rules.ts`)
  'readingRefusal.selector.group': 'Gruppe {index} von {total}: {reason}',
  'readingRefusal.selector.class': '{text}: kein Klassenname in IFC2X3, IFC4 oder IFC4X3',
  'readingRefusal.selector.classAndId': '{text}: Klasse und GlobalId fügen hier beide Bauteile hinzu, statt die Auswahl einzugrenzen. Als ein UND-Filter geht das nicht; Klasse und GlobalId als zwei getrennte Filter ausführen',
  'readingRefusal.selector.unexpected': '{text}: Dieser Filter ist hier nicht vorgesehen',
  'readingRefusal.selector.query': '{text}: Abfragen mit „query:“ werden bewusst nicht unterstützt, siehe docs/guide/selector-syntax.md',
  'readingRefusal.selector.globalId': '{text}: „GlobalId“ lässt sich nur mit „=“ oder „!=“ mit einer festen ID vergleichen; stattdessen die GlobalId allein angeben (#4094)',
  'readingRefusal.selector.attributeNull': '{text}: Ein Attribut lässt sich nicht mit NULL vergleichen',
  'readingRefusal.selector.keywordNull': '{text}: „{keyword}=“ lässt sich nicht mit NULL vergleichen',
  'readingRefusal.selector.nullOp': '{text}: NULL lässt sich nur mit „=“ oder „!=“ vergleichen',
  'readingRefusal.selector.predefinedTypeOp': '{text}: PredefinedType erlaubt nur „=“ und „!=“',
  'readingRefusal.selector.predefinedTypeRegex': '{text}: PredefinedType lässt sich nicht mit einem regulären Ausdruck prüfen',
  'readingRefusal.selector.locationValue': '{text}: „location=“ erwartet einen einfachen Geschossnamen, keinen regulären Ausdruck und nicht NULL',
  'readingRefusal.selector.locationOp': '{text}: „location=“ erlaubt nur „=“ und „!=“',
  'readingRefusal.selector.regex': '{text}: /{pattern}/ ist kein gültiger regulärer Ausdruck: {detail}',
  'readingRefusal.selector.quantity': '{text}: Ein Qto_-Set enthält Mengen und lässt sich nur mit einer Zahl vergleichen, nicht mit NULL, „*=“ oder Text',
  'readingRefusal.selector.opRegex': '{text}: „{op}“ lässt sich hier nicht mit einem regulären Ausdruck verwenden',
  'readingRefusal.selector.opValue': '{text}: „{op}“ lässt sich hier nicht mit diesem Wert verwenden',
  // Document files and the images in a document (`lib/document/document-file.ts`)
  'readingRefusal.document.notJson': 'Die Datei enthält kein gültiges JSON.',
  'readingRefusal.document.newer': 'Das Dokument wurde mit einer neueren Version von IFClite gespeichert (Dokumentversion {version}). Dieser Viewer liest Versionen bis {known}.',
  'readingRefusal.document.notDocument': 'Das ist keine Dokumentdatei.',
  'readingRefusal.document.entries': 'Im Dokument fehlen Angaben oder sind ungültig: {paths}',
  'readingRefusal.document.receipt': 'Der Nachweis der KI-Erstellung im Dokument ist ungültig.',
  'readingRefusal.document.unreadable': '{name} konnte nicht gelesen werden',
  'readingRefusal.document.templateSize': 'Die Dokumentvorlage ist grösser als 10 MiB',
  'readingRefusal.document.imageType': 'In ein Dokument lassen sich nur PNG- und JPEG-Bilder einfügen',
  'readingRefusal.document.imageSize': 'Das Bild ist {size} MB gross; erlaubt ist 1 MB, damit sich das Dokument gut teilen lässt',
  // A CSV import that stopped (`components/viewer/import-csv-draft.ts`)
  'readingRefusal.csv.denied': 'Nichts wurde importiert: Die aktuelle Rolle erlaubt keine Änderungen.',
  'readingRefusal.csv.stopped': 'Der Import wurde abgebrochen, bevor alle Zeilen geschrieben waren: {reason}',
  'readingRefusal.csv.undo': 'Die importierten Werte wurden geschrieben, liessen sich aber nicht in den Rückgängig-Verlauf aufnehmen: {reason}',
} as const;
