/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Catalogue } from '../../registry';

export const toursIt = {
  "tours.title.welcome": "Primi passi",
  "tours.title.ribbon": "La nuova barra multifunzione",
  "tours.title.measure-section": "Misurare e sezionare il modello",
  "tours.title.ids": "Validare il modello con IDS",
  "tours.title.clash": "Individuare le interferenze",
  "tours.title.compare": "Confrontare due revisioni",
  "tours.title.layers": "Livelli: gestire le versioni del modello come per il codice",
  "tours.title.lens": "Colorare il modello con le regole di visualizzazione",
  "tours.title.scripting": "Automatizzare con gli script",
  "tours.title.bcf": "Creare segnalazioni BCF",
  "tours.learnTab.startNamed": "Avvia il tour «{title}»",
  "tours.learnTab.replayNamed": "Ripeti il tour «{title}»",
  'tours.learnTab.description':
    'Le guide interattive si svolgono sul tuo modello o sul progetto dimostrativo incluso. Ogni passaggio può essere saltato.',
  'tours.learnTab.completedAriaLabel': 'Completato',
  'tours.learnTab.replay': 'Ripeti',
  'tours.learnTab.start': 'Avvia',
  'tours.learnTab.minutes': '{count} min',
  'tours.panelTourButton.startAriaLabel': 'Avvia la guida: {title}',
  'tours.panelTourButton.tooltip': '{title} (guida di {count} min)',
  'tours.tourHost.prereqAriaLabel': '{title}: prerequisiti',
  'tours.tourHost.prereqLayerStack': 'Questa guida richiede uno stack di layer composto. Carica lo stack dimostrativo (tre piccoli layer) per seguirla.',
  'tours.tourHost.prereqSecondModel': 'Questa guida richiede due revisioni caricate di un modello. Carica il progetto dimostrativo per seguirla.',
  'tours.tourHost.prereqModel': 'Questa guida richiede un modello caricato. Carica il progetto dimostrativo per seguirla, oppure apri prima un tuo file IFC.',
  'tours.tourHost.cancel': 'Annulla',
  'tours.tourHost.loadDemoStack': 'Carica lo stack dimostrativo',
  'tours.tourHost.loadDemoProject': 'Carica il progetto dimostrativo',
  'tours.tourInvite.start': 'Segui la guida di due minuti',
  'tours.tourInvite.dismissAriaLabel': 'Ignora l’invito alla guida',
  'tours.tourStepCard.ariaLabel': 'Passaggio {step} di {total} della guida: {title}',
  'tours.tourStepCard.endTourAriaLabel': 'Termina la guida',
  'tours.tourStepCard.redockedNotice': 'Per questo passaggio il pannello è stato riagganciato alla barra laterale.',
  'tours.tourStepCard.stuckHint': 'Bloccato? Salta questo passaggio e continua.',
  'tours.tourStepCard.skipStep': 'Salta passaggio',
  'tours.tourStepCard.skipUseDemo': 'Salta (usa la demo)',
  'tours.tourStepCard.done': 'Fine',
  'tours.tourStepCard.next': 'Avanti',
} satisfies Catalogue;
