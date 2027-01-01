/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What chart cards say about their numbers, the BCF servers of the connect form, and what a workflow node gave (#14911). */
export const panelHintsFr = {
  // What a chart card says about its numbers (`components/viewer/charts/ChartCard.tsx`)
  'panelHint.chart.noData': 'Aucune donnée',
  'panelHint.chart.buckets': { one: '{countDisplay} groupe', many: '{countDisplay} groupes', other: '{countDisplay} groupes' },
  'panelHint.chart.rows.elements': { one: '{countDisplay} élément', many: '{countDisplay} éléments', other: '{countDisplay} éléments' },
  'panelHint.chart.rows.clash': { one: '{countDisplay} collision', many: '{countDisplay} collisions', other: '{countDisplay} collisions' },
  'panelHint.chart.rows.bcf': { one: '{countDisplay} signalement', many: '{countDisplay} signalements', other: '{countDisplay} signalements' },
  'panelHint.chart.rows.schedule': { one: '{countDisplay} tâche', many: '{countDisplay} tâches', other: '{countDisplay} tâches' },
  'panelHint.chart.rows.ids': { one: '{countDisplay} résultat', many: '{countDisplay} résultats', other: '{countDisplay} résultats' },
  'panelHint.chart.rows.compare': { one: '{countDisplay} entrée', many: '{countDisplay} entrées', other: '{countDisplay} entrées' },
  'panelHint.chart.withoutValue': '{count} sans valeur',
  'panelHint.chart.withoutMeasure': '{count} sans mesure',
  'panelHint.chart.unsupported': '{count} non pris en charge',
  'panelHint.chart.cannotAggregate': 'Calcul impossible — modifiez le graphique',
  'panelHint.chart.filter': 'filtre : {selector}',
  'panelHint.chart.rule': 'règle : {rule}',
  'panelHint.chart.empty.elements': 'Aucun élément dans la portée choisie.',
  'panelHint.chart.empty.clash': 'Pas encore de résultats de collision — lancez une détection des collisions ({menu} › {command}).',
  'panelHint.chart.empty.bcf': 'Aucun signalement — ouvrez ou créez des signalements ({menu} › {command}).',
  'panelHint.chart.empty.schedule': 'Aucun planning — chargez-en un ({menu} › {command}).',
  'panelHint.chart.empty.ids': 'Pas encore de résultats IDS — lancez un contrôle IDS ({menu} › {command}).',
  'panelHint.chart.empty.compare': 'Pas encore de comparaison — comparez deux modèles ({menu} › {command}).',
  // The BCF servers of the connect form (`components/viewer/bcf/BCFServerConnectForm.tsx`)
  'panelHint.bcf.custom': 'Autre serveur BCF…',
  'panelHint.bcf.note.custom': 'Tout serveur BCF API 2.1, par ex. https://example.com/bcf.',
  'panelHint.bcf.note.vendor': 'Connectez-vous dans le navigateur avec votre compte chez le prestataire (nécessite l’identifiant client d’une application OAuth enregistrée auprès de lui), ou collez un jeton d’accès.',
  'panelHint.bcf.note.bimcollab': 'L’URL de votre espace, par ex. https://myspace.bimcollab.com. La même adresse que dans Solibri ou un gestionnaire BCF.',
  'panelHint.bcf.note.bimdata': 'Collez un jeton d’accès de votre compte BIMData (developers.bimdata.io).',
  'panelHint.bcf.note.buildagil': 'Connectez-vous avec votre compte buildagil.',
  'panelHint.bcf.note.catenda': 'Collez un jeton d’accès d’une application OAuth Catenda.',
  'panelHint.bcf.note.openproject': 'L’URL de votre instance suivie de /api/bcf, par ex. https://project.example.com/api/bcf. Créez une application OAuth avec identifiants client dans l’administration d’OpenProject.',
  'panelHint.bcf.auth.password': 'E-mail et mot de passe',
  'panelHint.bcf.auth.oauth': 'Connexion par le navigateur',
  'panelHint.bcf.auth.token': 'Jeton d’accès',
  'panelHint.bcf.auth.clientCredentials': 'Identifiant et secret client',
  // What a node of a workflow gave (`components/viewer/flow/FlowInspector.tsx`)
  'panelHint.flow.item': 'une valeur',
  'panelHint.flow.list': { one: 'liste · {count} valeur', many: 'liste · {count} valeurs', other: 'liste · {count} valeurs' },
  'panelHint.flow.group': { one: 'groupe · {count} branche · {values}', many: 'groupe · {count} branches · {values}', other: 'groupe · {count} branches · {values}' },
} as const;
