/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Why a large file cannot be streamed or a script not imported, for reasons of browser storage (#14777). */
export const storageRefusalsFr = {
  'storageRefusal.noWebGpu': 'WebGPU est indisponible, or il est nécessaire pour ouvrir des fichiers aussi volumineux',
  'storageRefusal.fileChanged': 'Le fichier IFC local a changé. Son index est en cours de reconstruction.',
  'storageRefusal.incompleteTile': 'Une partie du modèle IFC est incomplète (tuile {tile}). Références manquantes : {references}, éléments manquants : {missing}, éléments en échec : {failed}.',
  'storageRefusal.tileRefused': 'Une partie du modèle IFC ne peut pas être affichée : la carte graphique l’a refusée (tuile {tile}).',
  'storageRefusal.scriptsUnreadable': 'Les scripts enregistrés sont illisibles. Exportez les scripts de cette session avant de réparer le stockage du navigateur.',
  'storageRefusal.scriptsUnsupported': 'Les scripts enregistrés sont incomplets ou dans un format non pris en charge. Exportez les scripts de cette session avant de réparer le stockage.',
  'storageRefusal.scriptsDiffer': 'Les scripts de cet onglet diffèrent de ceux du navigateur. Exportez les scripts de cette session, puis rechargez la page avant l’importation.',
  'storageRefusal.scriptsUnsaved': 'Les scripts de cette session ne sont pas enregistrés dans le navigateur. Enregistrez-les ou exportez-les avant l’importation.',
  'storageRefusal.scriptsChanged': 'Les scripts enregistrés ont changé pendant la lecture de ce fichier. Vérifiez la bibliothèque actuelle, puis réessayez.',
  'storageRefusal.scriptsLibraryFull': 'La bibliothèque de scripts enregistrés est pleine.',
} as const;
