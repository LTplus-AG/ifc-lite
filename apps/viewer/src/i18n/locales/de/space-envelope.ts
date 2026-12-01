/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Catalogue } from '../../registry';

export const spaceEnvelopeDe = {
  'spaceEnvelope.label': 'Raumhülle bearbeiten',
  'spaceEnvelope.mode': 'Deckenform',
  'spaceEnvelope.flat': 'Flach',
  'spaceEnvelope.slope': 'Geneigt',
  'spaceEnvelope.pitched': 'Satteldach',
  'spaceEnvelope.floor': 'Bodenhöhe',
  'spaceEnvelope.left': 'Traufhöhe links',
  'spaceEnvelope.right': 'Traufhöhe rechts',
  'spaceEnvelope.ridge': 'Firsthöhe',
  'spaceEnvelope.pick': 'Eine Vorder- oder Schnittansicht verwenden. Auf einen Boden-, Trauf- oder Firstgriff klicken; zum Anwenden der Änderung bewegen und klicken. Enter übernimmt eingegebene Höhen. Alt setzt das Fangen aus.',
  'spaceEnvelope.move': 'Zeiger zu einer Dachkante oder einem Eckpunkt bewegen, um zu fangen; Klicken oder Enter wendet eine Änderung an. Escape bricht ab.',
  'spaceEnvelope.refused': 'Einen Raum mit vertikaler Rechteck- oder Polygonextrusion wählen. Eine vertikale Ansicht entlang der Dachneigung verwenden. Netz-, gemappte, gelochte, geneigte und nicht lesbare Geometrie kann nicht bearbeitet werden.',
  'spaceEnvelope.invalid': 'Die Decke muss über dem Boden und der First zwischen den Traufen liegen. Eine Satteldachdecke muss zum First hin ansteigen.',
} satisfies Catalogue;
