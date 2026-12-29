/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Why something typed or picked could not be read: selector text, document files, CSV rows (#14911). */
export const readingRefusalsIt = {
  // Several reasons in one sentence
  'readingRefusal.list': '{first}; {rest}',
  'readingRefusal.more': 'e altri {count}',
  // Parts of a selector that make no filter rule (`lib/search/selector-to-rules.ts`)
  'readingRefusal.selector.group': 'gruppo {index} di {total}: {reason}',
  'readingRefusal.selector.class': '{text}: non è un nome di classe in IFC2X3, IFC4 o IFC4X3',
  'readingRefusal.selector.classAndId': '{text}: la classe e il GlobalId qui aggiungono entrambi elementi invece di restringere la selezione. Un solo filtro AND non può esprimerlo; usa due filtri separati',
  'readingRefusal.selector.unexpected': '{text}: questo filtro non è previsto qui',
  'readingRefusal.selector.query': '{text}: le interrogazioni «query:» non sono volutamente supportate, vedi docs/guide/selector-syntax.md',
  'readingRefusal.selector.globalId': '{text}: «GlobalId» accetta solo «=» o «!=» con un ID esatto; indica invece il solo GlobalId (#4094)',
  'readingRefusal.selector.attributeNull': '{text}: un attributo non può essere confrontato con NULL',
  'readingRefusal.selector.keywordNull': '{text}: «{keyword}=» non può essere confrontato con NULL',
  'readingRefusal.selector.nullOp': '{text}: NULL si confronta solo con «=» o «!=»',
  'readingRefusal.selector.predefinedTypeOp': '{text}: PredefinedType accetta solo «=» e «!=»',
  'readingRefusal.selector.predefinedTypeRegex': '{text}: PredefinedType non può essere verificato con un’espressione regolare',
  'readingRefusal.selector.locationValue': '{text}: «location=» richiede un semplice nome di piano, non un’espressione regolare né NULL',
  'readingRefusal.selector.locationOp': '{text}: «location=» accetta solo «=» e «!=»',
  'readingRefusal.selector.regex': '{text}: /{pattern}/ non è un’espressione regolare valida: {detail}',
  'readingRefusal.selector.quantity': '{text}: un set Qto_ contiene quantità e si confronta solo con un numero, non con NULL, «*=» o testo',
  'readingRefusal.selector.opRegex': '{text}: «{op}» qui non è supportato con un’espressione regolare',
  'readingRefusal.selector.opValue': '{text}: «{op}» qui non è supportato con questo valore',
  // Document files and the images in a document (`lib/document/document-file.ts`)
  'readingRefusal.document.notJson': 'Il file non contiene JSON valido.',
  'readingRefusal.document.newer': 'Il documento è stato salvato con una versione più recente di IFClite (versione del documento {version}). Questo visualizzatore legge le versioni fino alla {known}.',
  'readingRefusal.document.notDocument': 'Questo non è un file di documento.',
  'readingRefusal.document.entries': 'Alcuni dati del documento mancano o non sono validi: {paths}',
  'readingRefusal.document.receipt': 'La traccia della generazione con IA nel documento non è valida.',
  'readingRefusal.document.unreadable': 'Impossibile leggere {name}',
  'readingRefusal.document.templateSize': 'Il modello di documento supera 10 MiB',
  'readingRefusal.document.imageType': 'In un documento si possono inserire solo immagini PNG e JPEG',
  'readingRefusal.document.imageSize': 'L’immagine è di {size} MB; il limite è 1 MB perché il documento resti facile da condividere',
  // A CSV import that stopped (`components/viewer/import-csv-draft.ts`)
  'readingRefusal.csv.denied': 'Nessun dato importato: il ruolo attuale non consente modifiche.',
  'readingRefusal.csv.stopped': 'L’importazione si è fermata prima di scrivere tutte le righe: {reason}',
  'readingRefusal.csv.undo': 'I valori importati sono stati scritti, ma non è stato possibile aggiungerli alla cronologia di annullamento: {reason}',
} as const;
