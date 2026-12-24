/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Why something typed or picked could not be read: selector text, document files, CSV rows (#14911). */
export const readingRefusalsRu = {
  // Several reasons in one sentence
  'readingRefusal.list': '{first}; {rest}',
  'readingRefusal.more': 'и ещё {count}',
  // Parts of a selector that make no filter rule (`lib/search/selector-to-rules.ts`)
  'readingRefusal.selector.group': 'группа {index} из {total}: {reason}',
  'readingRefusal.selector.class': '{text}: такого имени класса нет в IFC2X3, IFC4 и IFC4X3',
  'readingRefusal.selector.classAndId': '{text}: класс и GlobalId здесь добавляют элементы, а не сужают выбор. Одним фильтром «И» это не выразить; используйте два отдельных фильтра',
  'readingRefusal.selector.unexpected': '{text}: этот фильтр здесь не предусмотрен',
  'readingRefusal.selector.query': '{text}: запросы «query:» намеренно не поддерживаются, см. docs/guide/selector-syntax.md',
  'readingRefusal.selector.globalId': '{text}: «GlobalId» можно сравнивать только через «=» или «!=» с точным ID; укажите просто GlobalId (#4094)',
  'readingRefusal.selector.attributeNull': '{text}: атрибут нельзя сравнивать с NULL',
  'readingRefusal.selector.keywordNull': '{text}: «{keyword}=» нельзя сравнивать с NULL',
  'readingRefusal.selector.nullOp': '{text}: NULL можно сравнивать только через «=» или «!=»',
  'readingRefusal.selector.predefinedTypeOp': '{text}: PredefinedType допускает только «=» и «!=»',
  'readingRefusal.selector.predefinedTypeRegex': '{text}: PredefinedType нельзя проверить регулярным выражением',
  'readingRefusal.selector.locationValue': '{text}: для «location=» нужно простое имя этажа, а не регулярное выражение или NULL',
  'readingRefusal.selector.locationOp': '{text}: «location=» допускает только «=» и «!=»',
  'readingRefusal.selector.regex': '{text}: /{pattern}/ — недопустимое регулярное выражение: {detail}',
  'readingRefusal.selector.quantity': '{text}: набор Qto_ содержит количества, его можно сравнивать только с числом, но не с NULL, «*=» или текстом',
  'readingRefusal.selector.opRegex': '{text}: «{op}» здесь не поддерживается с регулярным выражением',
  'readingRefusal.selector.opValue': '{text}: «{op}» здесь не поддерживается с этим значением',
  // Document files and the images in a document (`lib/document/document-file.ts`)
  'readingRefusal.document.notJson': 'Файл не содержит корректного JSON.',
  'readingRefusal.document.newer': 'Документ сохранён в более новой версии IFClite (версия документа {version}). Этот просмотрщик читает версии до {known}.',
  'readingRefusal.document.notDocument': 'Это не файл документа.',
  'readingRefusal.document.entries': 'Некоторые данные документа отсутствуют или недопустимы: {paths}',
  'readingRefusal.document.receipt': 'Запись о создании с помощью ИИ в документе недопустима.',
  'readingRefusal.document.unreadable': 'Не удалось прочитать {name}',
  'readingRefusal.document.templateSize': 'Шаблон документа больше 10 МиБ',
  'readingRefusal.document.imageType': 'В документ можно вставлять только изображения PNG и JPEG',
  'readingRefusal.document.imageSize': 'Размер изображения {size} МБ; допускается не более 1 МБ, чтобы документом было удобно делиться',
  // A CSV import that stopped (`components/viewer/import-csv-draft.ts`)
  'readingRefusal.csv.denied': 'Ничего не импортировано: текущая роль не разрешает изменения.',
  'readingRefusal.csv.stopped': 'Импорт остановился до того, как были записаны все строки: {reason}',
  'readingRefusal.csv.undo': 'Импортированные значения записаны, но их не удалось добавить в историю отмены: {reason}',
} as const;
