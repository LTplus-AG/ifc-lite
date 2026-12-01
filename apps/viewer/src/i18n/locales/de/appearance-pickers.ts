/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Catalogue } from '../../registry';

export const appearancePickersDe = {
  "appearance.scan.surfaceSource": "{model} · Oberfläche {number}",
  "appearance.scan.pointCloudSource": "{model} · Punktwolke ({retained} der {seen}-Punkte bleiben erhalten)",
  "appearance.facePicker.error.miss": "Keine sichtbare Fläche unter dem Zeiger.",
  "appearance.facePicker.error.differentSurface": "Eine Fläche auf dem im Flächeneditor geöffneten Objekt auswählen.",
  "appearance.facePicker.error.ambiguous": "Diese dargestellte Fläche hat keine eindeutige Quellenidentität. Das Modell neu laden und erneut versuchen.",
  "appearance.facePicker.error.busy": "Bitte warten, bis die Vorschau des aktuellen Erscheinungsbilds abgeschlossen ist.",
} satisfies Catalogue;
