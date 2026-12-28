/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What chart cards say about their numbers, the BCF servers of the connect form, and what a workflow node gave (#14911). */
export const panelHintsIt = {
  // What a chart card says about its numbers (`components/viewer/charts/ChartCard.tsx`)
  'panelHint.chart.noData': 'Nessun dato',
  'panelHint.chart.buckets': { one: '{countDisplay} gruppo', many: '{countDisplay} gruppi', other: '{countDisplay} gruppi' },
  'panelHint.chart.rows.elements': { one: '{countDisplay} elemento', many: '{countDisplay} elementi', other: '{countDisplay} elementi' },
  'panelHint.chart.rows.clash': { one: '{countDisplay} interferenza', many: '{countDisplay} interferenze', other: '{countDisplay} interferenze' },
  'panelHint.chart.rows.bcf': { one: '{countDisplay} argomento', many: '{countDisplay} argomenti', other: '{countDisplay} argomenti' },
  'panelHint.chart.rows.schedule': { one: '{countDisplay} attività', many: '{countDisplay} attività', other: '{countDisplay} attività' },
  'panelHint.chart.rows.ids': { one: '{countDisplay} risultato', many: '{countDisplay} risultati', other: '{countDisplay} risultati' },
  'panelHint.chart.rows.compare': { one: '{countDisplay} voce', many: '{countDisplay} voci', other: '{countDisplay} voci' },
  'panelHint.chart.withoutValue': '{count} senza valore',
  'panelHint.chart.withoutMeasure': '{count} senza misura',
  'panelHint.chart.unsupported': '{count} non supportati',
  'panelHint.chart.cannotAggregate': 'Calcolo impossibile: modifica il grafico',
  'panelHint.chart.filter': 'filtro: {selector}',
  'panelHint.chart.rule': 'regola: {rule}',
  'panelHint.chart.empty.elements': 'Nessun elemento nell’ambito scelto.',
  'panelHint.chart.empty.clash': 'Ancora nessun risultato di interferenza: esegui un controllo ({menu} › {command}).',
  'panelHint.chart.empty.bcf': 'Nessun argomento BCF: apri o crea argomenti ({menu} › {command}).',
  'panelHint.chart.empty.schedule': 'Nessun programma lavori: caricane uno ({menu} › {command}).',
  'panelHint.chart.empty.ids': 'Ancora nessun risultato IDS: esegui un controllo IDS ({menu} › {command}).',
  'panelHint.chart.empty.compare': 'Ancora nessun confronto: confronta due modelli ({menu} › {command}).',
  // The BCF servers of the connect form (`components/viewer/bcf/BCFServerConnectForm.tsx`)
  'panelHint.bcf.custom': 'Altro server BCF…',
  'panelHint.bcf.note.custom': 'Qualsiasi server BCF API 2.1, ad es. https://example.com/bcf.',
  'panelHint.bcf.note.vendor': 'Accedi nel browser con il tuo account del fornitore (serve l’ID client di un’app OAuth registrata presso il fornitore) oppure incolla un token di accesso.',
  'panelHint.bcf.note.bimcollab': 'L’URL del tuo spazio, ad es. https://myspace.bimcollab.com. Lo stesso indirizzo usato in Solibri o in un gestore BCF.',
  'panelHint.bcf.note.bimdata': 'Incolla un token di accesso del tuo account BIMData (developers.bimdata.io).',
  'panelHint.bcf.note.buildagil': 'Accedi con il tuo account buildagil.',
  'panelHint.bcf.note.catenda': 'Incolla un token di accesso di un’applicazione OAuth Catenda.',
  'panelHint.bcf.note.openproject': 'L’URL della tua istanza seguito da /api/bcf, ad es. https://project.example.com/api/bcf. Crea un’applicazione OAuth con credenziali client nelle impostazioni di amministrazione di OpenProject.',
  'panelHint.bcf.auth.password': 'Email e password',
  'panelHint.bcf.auth.oauth': 'Accesso dal browser',
  'panelHint.bcf.auth.token': 'Token di accesso',
  'panelHint.bcf.auth.clientCredentials': 'ID e segreto client',
  // What a node of a workflow gave (`components/viewer/flow/FlowInspector.tsx`)
  'panelHint.flow.item': 'un valore',
  'panelHint.flow.list': { one: 'elenco · {count} valore', many: 'elenco · {count} valori', other: 'elenco · {count} valori' },
  'panelHint.flow.group': { one: 'gruppo · {count} ramo · {values}', many: 'gruppo · {count} rami · {values}', other: 'gruppo · {count} rami · {values}' },
} as const;
