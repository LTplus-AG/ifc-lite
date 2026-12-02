/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Catalogue } from '../../registry';

export const costReviewDe = {
  "costReview.title": "Bereitgestellte Kosten überprüfen",
  "costReview.hint": "Nur die vorgegebenen Beträge und Einheiten des Modells prüfen. Preis, Kostensatz und Währung werden nicht abgeleitet. Vorgänge wählen und vor dem Anwenden alle Änderungen an den IFC-Datensätzen prüfen.",
  "costReview.prepare": "Ausgewählte Kostenvorgänge überprüfen",
  "costReview.references": "Natives Ziel: {target} · Zugehörige Datensätze: {related}",
  "costReview.detach": "Gemeinsam genutzte Referenzen mithilfe der nativen Entfernungsregeln trennen. Unten alle geänderten und gelöschten Datensätze überprüfen.",
  "costReview.population": "{records} Quelldatensätze überprüft · {created} erstellt · {modified} geändert · {deleted} gelöscht. Erstellte IFC-Identitäten werden bei Übernehmen zugewiesen.",
  "costReview.nativeChanges": "Native IFC-Änderungen überprüfen, einschließlich gemeinsamer Verweise und Löschungen",
  "costReview.receiptProblem": "Die Änderungen wurden übernommen, ihre Beleg konnte jedoch nicht gespeichert werden. Der native Bearbeitungsverlauf enthält weiterhin die Änderungen.",
  "costReview.op.cost.schedule.create": "Kostenplan erstellen",
  "costReview.op.cost.item.create": "Kostenposition anlegen",
  "costReview.op.cost.value.create": "Bereitgestellten Kostenwert erstellen",
  "costReview.op.cost.quantity.create": "Vorgegebene Menge erstellen",
  "costReview.op.cost.items.nest": "Kostenpositionen verschachteln",
  "costReview.op.cost.schedule.assign": "Positionen dem Kostenplan zuweisen",
  "costReview.op.cost.item.assign": "Objekte einer Kostenposition zuordnen",
  "costReview.op.cost.item.values": "Kostenwerte der Position ersetzen",
  "costReview.op.cost.remove": "Kostendatensatz entfernen",
} satisfies Catalogue;
