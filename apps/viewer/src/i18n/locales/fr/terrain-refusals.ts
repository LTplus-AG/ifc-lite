/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** French refusal reasons for terrain cutting/replacement, zone emission, comparison and BCF review (#14777). */
export const terrainRefusalsFr = {
  'terrainRefusal.terrain.positionInvalid': 'La position du terrain n’est pas un nombre ou est trop grande pour la découpe.',
  'terrainRefusal.terrain.pointInvalid': 'Un point du terrain a une valeur qui n’est pas un nombre ou qui est trop grande pour la découpe.',
  'terrainRefusal.terrain.outlineInvalid': 'Le contour à découper comporte une coordonnée qui n’est pas un nombre ou qui est trop grande pour la découpe.',
  'terrainRefusal.terrain.triangleLimit': 'Le terrain dépasse la limite de triangles pour le remplacement.',
  'terrainRefusal.terrain.inputLimit': 'Le terrain est trop détaillé pour cette découpe.',
  'terrainRefusal.terrain.outputLimit': 'Le terrain découpé dépasse la taille maximale autorisée.',
  'terrainRefusal.terrain.unsupportedChannels': 'Le remplacement du terrain ne prend pas en charge les canaux de sommets fusionnés ou texturés.',
  'terrainRefusal.terrain.clipperLimit': 'Le terrain est trop détaillé pour être découpé ici.',
  'terrainRefusal.terrain.budgetRefused': 'Budget mémoire refusé pour le remplacement du terrain : {reason}',
  'terrainRefusal.terrain.aggregateLimit': 'Les terrains régionaux dépassent ensemble la limite de triangles pour le remplacement.',
  'terrainRefusal.terrain.retainedRefused': 'Admission des tampons conservés du terrain refusée : {reason}',
  'terrainRefusal.terrain.budget.inFlightBytes': 'limite de données de contexte en cours atteinte',
  'terrainRefusal.terrain.budget.decodedBytes': 'limite de mémoire de travail atteinte',
  'terrainRefusal.terrain.budget.gpuBytes': 'limite de mémoire graphique atteinte',
  'terrainRefusal.terrain.budget.textureBytes': 'limite de mémoire des textures atteinte',
  'terrainRefusal.terrain.budget.gpuTextureBytes': 'limite combinée de mémoire graphique et de textures atteinte',
  'terrainRefusal.terrain.budget.entityIds': 'limite d’identifiants d’éléments atteinte',
  'terrainRefusal.terrain.budget.reservations': 'trop de réservations de contexte actives',
  'terrainRefusal.terrain.budget.staleGeneration': 'la scène a changé avant la fin de cette mise à jour du terrain',
  'terrainRefusal.terrain.budget.disposed': 'la session de contexte de site a été fermée',
  'terrainRefusal.terrain.budget.released': 'la réservation mémoire a déjà été libérée',
  'terrainRefusal.terrain.budget.alreadyAdopted': 'la mise à jour du terrain a déjà été appliquée',
  'terrainRefusal.zones.schemaTooOld': '{model} est au format IFC2X3, qui ne dispose pas d’IfcSpatialZone.',
  'terrainRefusal.zones.rescaledByAlignment': '{model} a été recalé pour s’aligner sur un autre modèle ; ses coordonnées d’origine ne peuvent pas être retrouvées.',
  'terrainRefusal.zones.noMembers': 'Aucun élément de {model} ne se trouve dans une zone de cet ensemble.',
  'terrainRefusal.zones.noAnchor': '{model} n’a aucun étage ni contexte de représentation auquel ancrer les zones.',
  'terrainRefusal.zones.degenerateZone': 'Une zone de cet ensemble a une étendue nulle ; rien n’a été généré. Donnez-lui une taille réelle et réessayez.',
  'terrainRefusal.compare.alignmentUnavailable': 'L’alignement du modèle n’est pas disponible pour comparer la géométrie GPU.',
  'terrainRefusal.compare.modelsNotLoaded': 'Les deux modèles comparés doivent encore être chargés.',
  'terrainRefusal.bcf.stagedChanged': 'La publication BCF préparée a changé. Vérifiez le candidat actuel avant de publier.',
  'terrainRefusal.bcf.outboxChanged': 'La boîte d’envoi persistante a changé. Préparez et vérifiez à nouveau le candidat.',
} as const;
