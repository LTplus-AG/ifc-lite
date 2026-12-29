/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Why a large file cannot be streamed or a script not imported, for reasons of browser storage (#14777). */
export const storageRefusalsIt = {
  'storageRefusal.noWebGpu': 'WebGPU non è disponibile, ma serve per aprire file così grandi',
  'storageRefusal.fileChanged': 'Il file IFC locale è cambiato. Il suo indice viene ricostruito.',
  'storageRefusal.incompleteTile': 'Una parte del modello IFC è incompleta (riquadro {tile}). Riferimenti mancanti: {references}, elementi mancanti: {missing}, elementi non riusciti: {failed}.',
  'storageRefusal.tileRefused': 'Una parte del modello IFC non può essere mostrata: la scheda grafica l’ha rifiutata (riquadro {tile}).',
  'storageRefusal.scriptsUnreadable': 'Gli script salvati sono illeggibili. Esporta gli script di questa sessione prima di riparare l’archiviazione del browser.',
  'storageRefusal.scriptsUnsupported': 'Gli script salvati sono incompleti o in un formato non supportato. Esporta gli script di questa sessione prima di riparare l’archiviazione.',
  'storageRefusal.scriptsDiffer': 'Gli script in questa scheda sono diversi da quelli salvati nel browser. Esporta gli script di questa sessione, poi ricarica la pagina prima di importare.',
  'storageRefusal.scriptsUnsaved': 'Gli script di questa sessione non sono salvati nel browser. Salvali o esportali prima di importare.',
  'storageRefusal.scriptsChanged': 'Gli script salvati sono cambiati durante la lettura di questo file. Controlla la libreria attuale e riprova.',
  'storageRefusal.scriptsLibraryFull': 'La libreria degli script salvati è piena.',
} as const;
