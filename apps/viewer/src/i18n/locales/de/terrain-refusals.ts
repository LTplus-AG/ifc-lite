/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** German refusal reasons for terrain cutting/replacement, zone emission, comparison and BCF review (#14777). */
export const terrainRefusalsDe = {
  'terrainRefusal.terrain.positionInvalid': 'Die Position des Geländes ist keine Zahl oder zu groß zum Ausschneiden.',
  'terrainRefusal.terrain.pointInvalid': 'Ein Punkt des Geländes hat einen Wert, der keine Zahl oder zu groß zum Ausschneiden ist.',
  'terrainRefusal.terrain.outlineInvalid': 'Der auszuschneidende Umriss hat eine Koordinate, die keine Zahl oder zu groß zum Ausschneiden ist.',
  'terrainRefusal.terrain.triangleLimit': 'Das Gelände enthält zu viele Dreiecke für die Ersetzung.',
  'terrainRefusal.terrain.inputLimit': 'Das Gelände ist zu detailliert für diesen Ausschnitt.',
  'terrainRefusal.terrain.outputLimit': 'Das ausgeschnittene Gelände überschreitet die zulässige Größe.',
  'terrainRefusal.terrain.unsupportedChannels': 'Die Geländeersetzung unterstützt keine zusammengeführten oder texturierten Vertex-Kanäle.',
  'terrainRefusal.terrain.clipperLimit': 'Das Gelände ist hier zu detailliert zum Ausschneiden.',
  'terrainRefusal.terrain.budgetRefused': 'Speicherbudget für die Geländeersetzung abgelehnt: {reason}',
  'terrainRefusal.terrain.aggregateLimit': 'Die regionalen Gelände enthalten zusammen zu viele Dreiecke für die Ersetzung.',
  'terrainRefusal.terrain.retainedRefused': 'Aufnahme der gespeicherten Gelände-Puffer abgelehnt: {reason}',
  'terrainRefusal.terrain.budget.inFlightBytes': 'Limit für laufende Kontextdaten erreicht',
  'terrainRefusal.terrain.budget.decodedBytes': 'Arbeitsspeicher-Limit erreicht',
  'terrainRefusal.terrain.budget.gpuBytes': 'Grafikspeicher-Limit erreicht',
  'terrainRefusal.terrain.budget.textureBytes': 'Texturspeicher-Limit erreicht',
  'terrainRefusal.terrain.budget.gpuTextureBytes': 'Gesamtlimit für Grafik- und Texturspeicher erreicht',
  'terrainRefusal.terrain.budget.entityIds': 'Limit für Bauteil-Kennungen erreicht',
  'terrainRefusal.terrain.budget.reservations': 'zu viele aktive Kontext-Reservierungen',
  'terrainRefusal.terrain.budget.staleGeneration': 'die Szene hat sich geändert, bevor diese Geländeaktualisierung abgeschlossen war',
  'terrainRefusal.terrain.budget.disposed': 'die Umgebungssitzung wurde geschlossen',
  'terrainRefusal.terrain.budget.released': 'die Speicherreservierung wurde bereits freigegeben',
  'terrainRefusal.terrain.budget.alreadyAdopted': 'die Geländeaktualisierung wurde bereits übernommen',
  'terrainRefusal.zones.schemaTooOld': '{model} verwendet IFC2X3 und kennt kein IfcSpatialZone.',
  'terrainRefusal.zones.rescaledByAlignment': '{model} wurde für die Ausrichtung an einem anderen Modell neu verortet, sodass sich die eigenen Koordinaten nicht wiederherstellen lassen.',
  'terrainRefusal.zones.noMembers': 'Kein Bauteil von {model} liegt in einer Zone dieses Satzes.',
  'terrainRefusal.zones.noAnchor': '{model} hat kein Geschoss und keinen Darstellungskontext zum Verankern von Zonen.',
  'terrainRefusal.zones.degenerateZone': 'Eine Zone in diesem Satz hat keine Ausdehnung, daher wurde nichts erzeugt. Eine reale Größe vergeben und erneut versuchen.',
  'terrainRefusal.compare.alignmentUnavailable': 'Die Modellausrichtung ist für den Vergleich der GPU-Geometrie nicht verfügbar.',
  'terrainRefusal.compare.modelsNotLoaded': 'Beide verglichenen Modelle müssen noch geladen sein.',
  'terrainRefusal.bcf.stagedChanged': 'Die vorbereitete BCF-Veröffentlichung hat sich geändert. Den aktuellen Entwurf vor dem Veröffentlichen erneut prüfen.',
  'terrainRefusal.bcf.outboxChanged': 'Der dauerhafte Veröffentlichungs-Postausgang hat sich geändert. Den Entwurf erneut vorbereiten und prüfen.',
} as const;
