/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Catalogue } from '../../registry';

export const toursDe = {
  'tours.learnTab.description':
    'Interaktive Rundgänge laufen mit dem eigenen Modell oder dem mitgelieferten Demoprojekt. Jeder Schritt kann übersprungen werden.',
  'tours.learnTab.completedAriaLabel': 'Abgeschlossen',
  'tours.learnTab.replay': 'Wiederholen',
  'tours.learnTab.start': 'Starten',
  'tours.learnTab.minutes': '{count} Min.',
  'tours.panelTourButton.startAriaLabel': 'Rundgang starten: {title}',
  'tours.panelTourButton.tooltip': '{title} ({count}-minütiger Rundgang)',
  'tours.tourHost.prereqAriaLabel': '{title}: Voraussetzungen',
  'tours.tourHost.prereqLayerStack': 'Dieser Rundgang benötigt einen zusammengesetzten Ebenenstapel. Den Demostapel (drei kleine Ebenen) laden, um mitzumachen.',
  'tours.tourHost.prereqSecondModel': 'Dieser Rundgang benötigt zwei geladene Revisionen eines Modells. Das Demoprojekt laden, um mitzumachen.',
  'tours.tourHost.prereqModel': 'Dieser Rundgang benötigt ein geladenes Modell. Das Demoprojekt laden, um mitzumachen, oder zuerst eine eigene IFC-Datei öffnen.',
  'tours.tourHost.cancel': 'Abbrechen',
  'tours.tourHost.loadDemoStack': 'Demostapel laden',
  'tours.tourHost.loadDemoProject': 'Demoprojekt laden',
  'tours.tourInvite.start': 'Zweiminütigen Rundgang starten',
  'tours.tourInvite.dismissAriaLabel': 'Einladung zum Rundgang schließen',
  'tours.tourStepCard.ariaLabel': 'Rundgangschritt {step} von {total}: {title}',
  'tours.tourStepCard.endTourAriaLabel': 'Rundgang beenden',
  'tours.tourStepCard.redockedNotice': 'Der Bereich wurde für diesen Schritt wieder in die Seitenleiste angedockt.',
  'tours.tourStepCard.stuckHint': 'Kein Weiterkommen? Diesen Schritt überspringen und weitermachen.',
  'tours.tourStepCard.skipStep': 'Schritt überspringen',
  'tours.tourStepCard.skipUseDemo': 'Überspringen (Demo verwenden)',
  'tours.tourStepCard.done': 'Fertig',
  'tours.tourStepCard.next': 'Weiter',
} satisfies Catalogue;
