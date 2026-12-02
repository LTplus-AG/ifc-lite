/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Catalogue } from '../../registry';

export const moveRotateDe = {
  'moveRotate.mirror.label': "Spiegeln",
  'moveRotate.mirror.hintStart': "Ersten Punkt der Spiegelachse anklicken",
  'moveRotate.mirror.hintEnd': "Zweiten Achsenpunkt anklicken oder Winkel eingeben und Enter · Alt behält das Original",
  'moveRotate.mirror.keepOriginal': "Original behalten",
  'moveRotate.offset.label': "Versetzen",
  'moveRotate.offset.hint': "Positiven Abstand eingeben und die Seite für die parallele Kopie anklicken",
  'moveRotate.offset.wallOnly': "Eine gerade Wand zum Versetzen auswählen",
  'commands.model.mirror': "Auswahl spiegeln (Modellbereich)",
  'commands.model.offset': "Wand versetzen (Modellbereich)",
  'moveRotate.move.label': 'Verschieben',
  'moveRotate.move.hintBase': 'Auf den Ausgangspunkt klicken oder einen Abstand eingeben',
  'moveRotate.move.hintTarget': 'Auf das Ziel klicken oder Abstand und Richtung eingeben und dann Enter drücken',
  'moveRotate.rotate.label': 'Drehen',
  'moveRotate.rotate.hintStart': 'Auf den Ring klicken, um die Drehung zu beginnen, oder einen Winkel eingeben · P wählt einen anderen Drehpunkt',
  'moveRotate.rotate.hintAngle': 'Klicken, um die Drehung abzuschließen (15°-Schritte, Alt dreht frei), oder einen Winkel eingeben',
  'moveRotate.rotate.hintPivot': 'Auf den Drehpunkt klicken',
  'moveRotate.rotate.pivot': 'Drehpunkt',
  'moveRotate.rotate.pivotTitle': 'Drehpunkt wählen ({key})',
  'moveRotate.field.distance': 'Abstand',
  'moveRotate.field.direction': 'Richtung',
  'moveRotate.field.angle': 'Winkel',
  'moveRotate.noSelection': 'Zuerst auswählen, was verschoben werden soll',
  'moveRotate.refused': 'Ein Teil der Auswahl kann nicht verschoben werden: Seine Platzierung hängt nicht an seinem Geschoss',
  'moveRotate.tool.move': 'Verschieben',
  'moveRotate.tool.rotate': 'Drehen',
  'moveRotate.handle.move': 'Auswahl verschieben ({key})',
  'moveRotate.handle.rotate': 'Auswahl drehen ({key})',
  'commands.model.move': 'Auswahl verschieben (Modell-Arbeitsbereich)',
  'commands.model.rotate': 'Auswahl drehen (Modell-Arbeitsbereich)',
  'commands.command.rotatePivot': 'Drehpunkt wählen (beim Drehen)',
} satisfies Catalogue;
