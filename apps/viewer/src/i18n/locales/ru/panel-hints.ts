/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What chart cards say about their numbers, the BCF servers of the connect form, and what a workflow node gave (#14911). */
export const panelHintsRu = {
  // What a chart card says about its numbers (`components/viewer/charts/ChartCard.tsx`)
  'panelHint.chart.noData': 'Нет данных',
  'panelHint.chart.buckets': { one: '{countDisplay} группа', few: '{countDisplay} группы', many: '{countDisplay} групп', other: '{countDisplay} групп' },
  'panelHint.chart.rows.elements': { one: '{countDisplay} элемент', few: '{countDisplay} элемента', many: '{countDisplay} элементов', other: '{countDisplay} элементов' },
  'panelHint.chart.rows.clash': { one: '{countDisplay} коллизия', few: '{countDisplay} коллизии', many: '{countDisplay} коллизий', other: '{countDisplay} коллизий' },
  'panelHint.chart.rows.bcf': { one: '{countDisplay} проблема', few: '{countDisplay} проблемы', many: '{countDisplay} проблем', other: '{countDisplay} проблем' },
  'panelHint.chart.rows.schedule': { one: '{countDisplay} задача', few: '{countDisplay} задачи', many: '{countDisplay} задач', other: '{countDisplay} задач' },
  'panelHint.chart.rows.ids': { one: '{countDisplay} результат', few: '{countDisplay} результата', many: '{countDisplay} результатов', other: '{countDisplay} результатов' },
  'panelHint.chart.rows.compare': { one: '{countDisplay} запись', few: '{countDisplay} записи', many: '{countDisplay} записей', other: '{countDisplay} записей' },
  'panelHint.chart.withoutValue': '{count} без значения',
  'panelHint.chart.withoutMeasure': '{count} без измеряемой величины',
  'panelHint.chart.unsupported': '{count} не поддерживается',
  'panelHint.chart.cannotAggregate': 'Расчёт невозможен — измените диаграмму',
  'panelHint.chart.filter': 'фильтр: {selector}',
  'panelHint.chart.rule': 'правило: {rule}',
  'panelHint.chart.empty.elements': 'В выбранной области нет элементов.',
  'panelHint.chart.empty.clash': 'Результатов проверки коллизий пока нет — запустите проверку ({menu} › {command}).',
  'panelHint.chart.empty.bcf': 'Нет проблем — откройте или создайте проблемы ({menu} › {command}).',
  'panelHint.chart.empty.schedule': 'Нет графика — загрузите его ({menu} › {command}).',
  'panelHint.chart.empty.ids': 'Результатов IDS пока нет — запустите проверку IDS ({menu} › {command}).',
  'panelHint.chart.empty.compare': 'Сравнения пока нет — сравните две модели ({menu} › {command}).',
  // The BCF servers of the connect form (`components/viewer/bcf/BCFServerConnectForm.tsx`)
  'panelHint.bcf.custom': 'Другой сервер BCF…',
  'panelHint.bcf.note.custom': 'Любой сервер с BCF API 2.1, например https://example.com/bcf.',
  'panelHint.bcf.note.vendor': 'Войдите в браузере с учётной записью поставщика (нужен ID клиента OAuth-приложения, зарегистрированного у поставщика) или вставьте токен доступа.',
  'panelHint.bcf.note.bimcollab': 'URL вашего пространства, например https://myspace.bimcollab.com. Тот же адрес, что в Solibri или менеджере BCF.',
  'panelHint.bcf.note.bimdata': 'Вставьте токен доступа из учётной записи BIMData (developers.bimdata.io).',
  'panelHint.bcf.note.buildagil': 'Войдите с учётной записью buildagil.',
  'panelHint.bcf.note.catenda': 'Вставьте токен доступа из OAuth-приложения Catenda.',
  'panelHint.bcf.note.openproject': 'URL вашей установки с /api/bcf в конце, например https://project.example.com/api/bcf. Создайте OAuth-приложение с учётными данными клиента в настройках администрирования OpenProject.',
  'panelHint.bcf.auth.password': 'Эл. почта и пароль',
  'panelHint.bcf.auth.oauth': 'Вход через браузер',
  'panelHint.bcf.auth.token': 'Токен доступа',
  'panelHint.bcf.auth.clientCredentials': 'ID и секрет клиента',
  // What a node of a workflow gave (`components/viewer/flow/FlowInspector.tsx`)
  'panelHint.flow.item': 'одно значение',
  'panelHint.flow.list': { one: 'список · {count} значение', few: 'список · {count} значения', many: 'список · {count} значений', other: 'список · {count} значения' },
  'panelHint.flow.group': { one: 'группа · {count} ветвь · {values}', few: 'группа · {count} ветви · {values}', many: 'группа · {count} ветвей · {values}', other: 'группа · {count} ветви · {values}' },
} as const;
