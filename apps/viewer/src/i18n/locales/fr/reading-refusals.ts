/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Why something typed or picked could not be read: selector text, document files, CSV rows (#14911). */
export const readingRefusalsFr = {
  // Several reasons in one sentence
  'readingRefusal.list': '{first} ; {rest}',
  'readingRefusal.more': 'et {count} autres',
  // Parts of a selector that make no filter rule (`lib/search/selector-to-rules.ts`)
  'readingRefusal.selector.group': 'groupe {index} sur {total} : {reason}',
  'readingRefusal.selector.class': '{text} : ce n’est pas un nom de classe dans IFC2X3, IFC4 ou IFC4X3',
  'readingRefusal.selector.classAndId': '{text} : la classe et le GlobalId ajoutent ici tous deux des éléments au lieu de restreindre la sélection. Un seul filtre ET ne peut pas l’exprimer ; utilisez deux filtres séparés',
  'readingRefusal.selector.unexpected': '{text} : ce filtre n’est pas prévu ici',
  'readingRefusal.selector.query': '{text} : les requêtes « query: » ne sont volontairement pas prises en charge, voir docs/guide/selector-syntax.md',
  'readingRefusal.selector.globalId': '{text} : « GlobalId » n’accepte que « = » ou « != » avec un identifiant exact ; indiquez plutôt le GlobalId seul (#4094)',
  'readingRefusal.selector.attributeNull': '{text} : un attribut ne peut pas être comparé à NULL',
  'readingRefusal.selector.keywordNull': '{text} : « {keyword}= » ne peut pas être comparé à NULL',
  'readingRefusal.selector.nullOp': '{text} : NULL ne se compare qu’avec « = » ou « != »',
  'readingRefusal.selector.predefinedTypeOp': '{text} : PredefinedType n’accepte que « = » et « != »',
  'readingRefusal.selector.predefinedTypeRegex': '{text} : PredefinedType ne peut pas être testé avec une expression régulière',
  'readingRefusal.selector.locationValue': '{text} : « location= » attend un simple nom d’étage, pas une expression régulière ni NULL',
  'readingRefusal.selector.locationOp': '{text} : « location= » n’accepte que « = » et « != »',
  'readingRefusal.selector.regex': '{text} : /{pattern}/ n’est pas une expression régulière valide : {detail}',
  'readingRefusal.selector.quantity': '{text} : un jeu Qto_ contient des quantités et ne se compare qu’à un nombre, pas à NULL, « *= » ou du texte',
  'readingRefusal.selector.opRegex': '{text} : « {op} » n’est pas pris en charge ici avec une expression régulière',
  'readingRefusal.selector.opValue': '{text} : « {op} » n’est pas pris en charge ici avec cette valeur',
  // Document files and the images in a document (`lib/document/document-file.ts`)
  'readingRefusal.document.notJson': 'Le fichier ne contient pas de JSON valide.',
  'readingRefusal.document.newer': 'Le document a été enregistré avec une version plus récente d’IFClite (version de document {version}). Cette visionneuse lit les versions jusqu’à {known}.',
  'readingRefusal.document.notDocument': 'Ce n’est pas un fichier de document.',
  'readingRefusal.document.entries': 'Des données du document manquent ou ne sont pas valides : {paths}',
  'readingRefusal.document.receipt': 'La trace de la génération par IA dans le document n’est pas valide.',
  'readingRefusal.document.unreadable': 'Impossible de lire {name}',
  'readingRefusal.document.templateSize': 'Le modèle de document dépasse 10 Mio',
  'readingRefusal.document.imageType': 'Seules des images PNG et JPEG peuvent être placées dans un document',
  'readingRefusal.document.imageSize': 'L’image fait {size} Mo ; la limite est de 1 Mo pour que le document reste facile à partager',
  // A CSV import that stopped (`components/viewer/import-csv-draft.ts`)
  'readingRefusal.csv.denied': 'Rien n’a été importé : le rôle actuel n’autorise pas les modifications.',
  'readingRefusal.csv.stopped': 'L’import s’est arrêté avant d’avoir écrit toutes les lignes : {reason}',
  'readingRefusal.csv.undo': 'Les valeurs importées ont été écrites, mais n’ont pas pu être ajoutées à l’historique d’annulation : {reason}',
} as const;
