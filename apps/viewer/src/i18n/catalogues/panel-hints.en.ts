/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What chart cards say about their numbers, the BCF servers of the connect form, and what a workflow node gave (#14911). */
export const panelHintsEn = {
  // What a chart card says about its numbers (`components/viewer/charts/ChartCard.tsx`)
  'panelHint.chart.noData': 'No data',
  'panelHint.chart.buckets': { one: '{countDisplay} bucket', other: '{countDisplay} buckets' },
  'panelHint.chart.rows.elements': { one: '{countDisplay} element', other: '{countDisplay} elements' },
  'panelHint.chart.rows.clash': { one: '{countDisplay} clash', other: '{countDisplay} clashes' },
  'panelHint.chart.rows.bcf': { one: '{countDisplay} topic', other: '{countDisplay} topics' },
  'panelHint.chart.rows.schedule': { one: '{countDisplay} task', other: '{countDisplay} tasks' },
  'panelHint.chart.rows.ids': { one: '{countDisplay} result', other: '{countDisplay} results' },
  'panelHint.chart.rows.compare': { one: '{countDisplay} entry', other: '{countDisplay} entries' },
  'panelHint.chart.withoutValue': '{count} without a value',
  'panelHint.chart.withoutMeasure': '{count} without a measure',
  'panelHint.chart.unsupported': '{count} unsupported',
  'panelHint.chart.cannotAggregate': 'Cannot aggregate — edit the chart',
  'panelHint.chart.filter': 'filter: {selector}',
  'panelHint.chart.rule': 'rule: {rule}',
  'panelHint.chart.empty.elements': 'No elements in scope.',
  'panelHint.chart.empty.clash': 'No clash results yet — run a clash check ({menu} › {command}).',
  'panelHint.chart.empty.bcf': 'No BCF topics — open or create topics ({menu} › {command}).',
  'panelHint.chart.empty.schedule': 'No schedule — load one ({menu} › {command}).',
  'panelHint.chart.empty.ids': 'No IDS results yet — run an IDS check ({menu} › {command}).',
  'panelHint.chart.empty.compare': 'No comparison yet — compare two models ({menu} › {command}).',
  // The BCF servers of the connect form (`components/viewer/bcf/BCFServerConnectForm.tsx`)
  'panelHint.bcf.custom': 'Custom BCF server…',
  'panelHint.bcf.note.custom': 'Any BCF API 2.1 server, e.g. https://example.com/bcf.',
  'panelHint.bcf.note.vendor': 'Sign in with your vendor account in the browser (needs the client id of an OAuth app registered with the vendor), or paste an access token.',
  'panelHint.bcf.note.bimcollab': 'Your space URL, e.g. https://myspace.bimcollab.com. The same address you give Solibri or a BCF manager.',
  'panelHint.bcf.note.bimdata': 'Paste an access token from your BIMData account (developers.bimdata.io).',
  'panelHint.bcf.note.buildagil': 'Sign in with your buildagil account.',
  'panelHint.bcf.note.catenda': 'Paste an access token from a Catenda OAuth application.',
  'panelHint.bcf.note.openproject': 'Your instance URL plus /api/bcf, e.g. https://project.example.com/api/bcf. Create an OAuth application with client credentials in the OpenProject admin settings.',
  'panelHint.bcf.auth.password': 'Email & password',
  'panelHint.bcf.auth.oauth': 'Sign in via browser',
  'panelHint.bcf.auth.token': 'Access token',
  'panelHint.bcf.auth.clientCredentials': 'Client ID & secret',
  // What a node of a workflow gave (`components/viewer/flow/FlowInspector.tsx`)
  'panelHint.flow.item': 'item',
  'panelHint.flow.list': { one: 'list · {count} value', other: 'list · {count} values' },
  'panelHint.flow.group': { one: 'group · {count} branch · {values}', other: 'group · {count} branches · {values}' },
} as const;
