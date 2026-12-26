/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Italian refusal reasons for terrain cutting/replacement, zone emission, comparison and BCF review (#14777). */
export const terrainRefusalsIt = {
  'terrainRefusal.terrain.positionInvalid': 'La posizione del terreno non è un numero o è troppo grande per il taglio.',
  'terrainRefusal.terrain.pointInvalid': 'Un punto del terreno ha un valore che non è un numero o è troppo grande per il taglio.',
  'terrainRefusal.terrain.outlineInvalid': 'Il contorno da ritagliare contiene una coordinata che non è un numero o è troppo grande per il taglio.',
  'terrainRefusal.terrain.triangleLimit': 'Il terreno supera il limite di triangoli per la sostituzione.',
  'terrainRefusal.terrain.inputLimit': 'Il terreno è troppo dettagliato per questo taglio.',
  'terrainRefusal.terrain.outputLimit': 'Il terreno ritagliato supera la dimensione massima consentita.',
  'terrainRefusal.terrain.unsupportedChannels': 'La sostituzione del terreno non supporta canali di vertici uniti o con texture.',
  'terrainRefusal.terrain.clipperLimit': 'Il terreno è troppo dettagliato per essere tagliato qui.',
  'terrainRefusal.terrain.budgetRefused': 'Budget di memoria rifiutato per la sostituzione del terreno: {reason}',
  'terrainRefusal.terrain.aggregateLimit': 'I terreni regionali superano insieme il limite di triangoli per la sostituzione.',
  'terrainRefusal.terrain.retainedRefused': 'Ammissione dei buffer conservati del terreno rifiutata: {reason}',
  'terrainRefusal.terrain.budget.inFlightBytes': 'limite dei dati di contesto in transito raggiunto',
  'terrainRefusal.terrain.budget.decodedBytes': 'limite della memoria di lavoro raggiunto',
  'terrainRefusal.terrain.budget.gpuBytes': 'limite della memoria grafica raggiunto',
  'terrainRefusal.terrain.budget.textureBytes': 'limite della memoria delle texture raggiunto',
  'terrainRefusal.terrain.budget.gpuTextureBytes': 'limite combinato della memoria grafica e delle texture raggiunto',
  'terrainRefusal.terrain.budget.entityIds': 'limite degli identificatori di elementi raggiunto',
  'terrainRefusal.terrain.budget.reservations': 'troppe prenotazioni di contesto attive',
  'terrainRefusal.terrain.budget.staleGeneration': 'la scena è cambiata prima del completamento di questo aggiornamento del terreno',
  'terrainRefusal.terrain.budget.disposed': 'la sessione di contesto del sito è stata chiusa',
  'terrainRefusal.terrain.budget.released': 'la prenotazione di memoria è già stata rilasciata',
  'terrainRefusal.terrain.budget.alreadyAdopted': 'l’aggiornamento del terreno è già stato applicato',
  'terrainRefusal.zones.schemaTooOld': '{model} usa IFC2X3, che non dispone di IfcSpatialZone.',
  'terrainRefusal.zones.rescaledByAlignment': '{model} è stato riposizionato per allinearsi a un altro modello, quindi non è possibile recuperare le sue coordinate originali.',
  'terrainRefusal.zones.noMembers': 'Nessun elemento di {model} rientra in una zona di questo insieme.',
  'terrainRefusal.zones.noAnchor': '{model} non ha alcun piano né contesto di rappresentazione a cui ancorare le zone.',
  'terrainRefusal.zones.degenerateZone': 'Una zona di questo insieme ha estensione nulla, quindi non è stato generato nulla. Imposta una dimensione reale e riprova.',
  'terrainRefusal.compare.alignmentUnavailable': 'L’allineamento del modello non è disponibile per confrontare la geometria GPU.',
  'terrainRefusal.compare.modelsNotLoaded': 'Entrambi i modelli confrontati devono essere ancora caricati.',
  'terrainRefusal.bcf.stagedChanged': 'La pubblicazione BCF preparata è cambiata. Controlla il candidato attuale prima di pubblicare.',
  'terrainRefusal.bcf.outboxChanged': 'La posta in uscita persistente è cambiata. Prepara e verifica di nuovo il candidato.',
} as const;
