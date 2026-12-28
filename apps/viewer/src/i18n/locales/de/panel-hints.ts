/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What chart cards say about their numbers, the BCF servers of the connect form, and what a workflow node gave (#14911). */
export const panelHintsDe = {
  // What a chart card says about its numbers (`components/viewer/charts/ChartCard.tsx`)
  'panelHint.chart.noData': 'Keine Daten',
  'panelHint.chart.buckets': { one: '{countDisplay} Gruppe', other: '{countDisplay} Gruppen' },
  'panelHint.chart.rows.elements': { one: '{countDisplay} Bauteil', other: '{countDisplay} Bauteile' },
  'panelHint.chart.rows.clash': { one: '{countDisplay} Kollision', other: '{countDisplay} Kollisionen' },
  'panelHint.chart.rows.bcf': { one: '{countDisplay} Thema', other: '{countDisplay} Themen' },
  'panelHint.chart.rows.schedule': { one: '{countDisplay} Aufgabe', other: '{countDisplay} Aufgaben' },
  'panelHint.chart.rows.ids': { one: '{countDisplay} Ergebnis', other: '{countDisplay} Ergebnisse' },
  'panelHint.chart.rows.compare': { one: '{countDisplay} Eintrag', other: '{countDisplay} Einträge' },
  'panelHint.chart.withoutValue': '{count} ohne Wert',
  'panelHint.chart.withoutMeasure': '{count} ohne Messwert',
  'panelHint.chart.unsupported': '{count} nicht unterstützt',
  'panelHint.chart.cannotAggregate': 'Auswertung nicht möglich – Diagramm bearbeiten',
  'panelHint.chart.filter': 'Filter: {selector}',
  'panelHint.chart.rule': 'Regel: {rule}',
  'panelHint.chart.empty.elements': 'Keine Bauteile im gewählten Umfang.',
  'panelHint.chart.empty.clash': 'Noch keine Kollisionsergebnisse – eine Kollisionsprüfung ausführen ({menu} › {command}).',
  'panelHint.chart.empty.bcf': 'Keine BCF-Themen – Themen öffnen oder anlegen ({menu} › {command}).',
  'panelHint.chart.empty.schedule': 'Kein Terminplan – einen laden ({menu} › {command}).',
  'panelHint.chart.empty.ids': 'Noch keine IDS-Ergebnisse – eine IDS-Prüfung ausführen ({menu} › {command}).',
  'panelHint.chart.empty.compare': 'Noch kein Vergleich – zwei Modelle vergleichen ({menu} › {command}).',
  // The BCF servers of the connect form (`components/viewer/bcf/BCFServerConnectForm.tsx`)
  'panelHint.bcf.custom': 'Eigener BCF-Server…',
  'panelHint.bcf.note.custom': 'Jeder Server mit BCF API 2.1, z. B. https://example.com/bcf.',
  'panelHint.bcf.note.vendor': 'Im Browser mit dem Konto des Anbieters anmelden (dafür ist die Client-ID einer beim Anbieter registrierten OAuth-App nötig) oder ein Zugriffstoken einfügen.',
  'panelHint.bcf.note.bimcollab': 'Die URL des Arbeitsbereichs, z. B. https://myspace.bimcollab.com. Dieselbe Adresse wie in Solibri oder einem BCF-Manager.',
  'panelHint.bcf.note.bimdata': 'Ein Zugriffstoken aus dem BIMData-Konto einfügen (developers.bimdata.io).',
  'panelHint.bcf.note.buildagil': 'Mit dem buildagil-Konto anmelden.',
  'panelHint.bcf.note.catenda': 'Ein Zugriffstoken aus einer OAuth-Anwendung von Catenda einfügen.',
  'panelHint.bcf.note.openproject': 'Die URL der eigenen Installation mit /api/bcf am Ende, z. B. https://project.example.com/api/bcf. In der OpenProject-Administration eine OAuth-Anwendung mit Client-Zugangsdaten anlegen.',
  'panelHint.bcf.auth.password': 'E-Mail und Passwort',
  'panelHint.bcf.auth.oauth': 'Anmeldung im Browser',
  'panelHint.bcf.auth.token': 'Zugriffstoken',
  'panelHint.bcf.auth.clientCredentials': 'Client-ID und Geheimschlüssel',
  // What a node of a workflow gave (`components/viewer/flow/FlowInspector.tsx`)
  'panelHint.flow.item': 'ein Wert',
  'panelHint.flow.list': { one: 'Liste · {count} Wert', other: 'Liste · {count} Werte' },
  'panelHint.flow.group': { one: 'Gruppe · {count} Zweig · {values}', other: 'Gruppe · {count} Zweige · {values}' },
} as const;
