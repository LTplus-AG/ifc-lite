/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Why a large file cannot be streamed or a script not imported, for reasons of browser storage (#14777). */
export const storageRefusalsRu = {
  'storageRefusal.noWebGpu': 'WebGPU недоступен, а без него такие большие файлы не открыть',
  'storageRefusal.fileChanged': 'Локальный файл IFC изменился. Его индекс строится заново.',
  'storageRefusal.incompleteTile': 'Часть модели IFC неполна (фрагмент {tile}). Недостающих ссылок: {references}, недостающих элементов: {missing}, элементов с ошибкой: {failed}.',
  'storageRefusal.tileRefused': 'Часть модели IFC нельзя показать: видеокарта её не приняла (фрагмент {tile}).',
  'storageRefusal.scriptsUnreadable': 'Сохранённые скрипты не читаются. Экспортируйте скрипты этого сеанса, прежде чем восстанавливать хранилище браузера.',
  'storageRefusal.scriptsUnsupported': 'Сохранённые скрипты неполны или записаны в неподдерживаемом формате. Экспортируйте скрипты этого сеанса, прежде чем восстанавливать хранилище.',
  'storageRefusal.scriptsDiffer': 'Скрипты в этой вкладке отличаются от сохранённых в браузере. Экспортируйте скрипты этого сеанса и перезагрузите страницу перед импортом.',
  'storageRefusal.scriptsUnsaved': 'Скрипты этого сеанса не сохранены в браузере. Сохраните или экспортируйте их перед импортом.',
  'storageRefusal.scriptsChanged': 'Сохранённые скрипты изменились, пока читался этот файл. Проверьте текущую библиотеку и повторите попытку.',
  'storageRefusal.scriptsLibraryFull': 'Библиотека сохранённых скриптов заполнена.',
} as const;
