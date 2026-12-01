/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Catalogue } from '../../registry';

export const flowReviewDe = {
  "flowReview.title": "KI-Vorschlag prüfen",
  "flowReview.paused": {
    "one": "Der Lauf wurde bei {nodes} angehalten. Nachfolgende Knoten laufen erst, wenn dieser Vorschlag genehmigt wird.",
    "other": "Der Lauf wurde bei {nodes} angehalten. Nachfolgende Knoten laufen erst, wenn dieser Vorschlag genehmigt wird."
  },
  "flowReview.node": "{node} ({type})",
  "flowReview.digest": "Vorschlag {digest}",
  "flowReview.created": "Zur Prüfung gespeichert {time}",
  "flowReview.coverage.classify": "{rows} Zeilen · {classified} klassifiziert · {unknown} unbekannt · {failed} fehlgeschlagen · {notSent} nicht gesendet · {requests} Anfragen · Modell {model}",
  "flowReview.coverage.summarize": "{rows} Zeilen · {sent} gesendet · {sections} Abschnitte · {uncited} ohne Beleg · {requests} Anfragen · Modell {model}",
  "flowReview.coverage.extract": "{passages} Passagen · {sent} gesendet · {records} Datensätze · {unsupported} unbelegt · {requests} Anfragen · Modell {model}",
  "flowReview.approve": "Genehmigen und fortsetzen",
  "flowReview.resume": "Fortsetzen",
  "flowReview.reject": "Ablehnen",
  "flowReview.dismiss": "Schließen",
  "flowReview.state.prepared": "Nachfolgende Knoten wurden noch nicht ausgeführt. Genau diesen Vorschlag zum Fortsetzen genehmigen oder ablehnen.",
  "flowReview.state.reviewed": "Genehmigt. Beim Fortsetzen wird der restliche Graph auf Basis genau dieses Vorschlags ausgeführt.",
  "flowReview.state.applying": "Fortsetzen mit genehmigtem Vorschlag…",
  "flowReview.state.completed": "Mit genehmigtem Vorschlag fortgesetzt. Vor der Pause abgeschlossene Knoten wurden wiederhergestellt und nicht erneut ausgeführt. Für diesen Vorschlag wurde keine neue KI-Anfrage gesendet.",
  "flowReview.state.partial": "Die Fortsetzung wurde nicht abgeschlossen ({reason}). Nachfolgende Auswirkungen können unvollständig sein; dieser Vorschlag kann nicht erneut fortgesetzt werden. Den Graphen für eine neue Prüfung erneut ausführen.",
  "flowReview.state.rejected": "Abgelehnt. Keine dem Vorschlag nachfolgenden Knoten wurden ausgeführt.",
  "flowReview.refused.graph-changed": "Der Graph oder seine Ausführungseingaben wurden nach Erstellung dieses Vorschlags geändert. Den Graphen für eine neue Prüfung erneut ausführen.",
  "flowReview.refused.sources-changed": "Die Modelle oder ihre Bearbeitungen wurden nach Erstellung dieses Vorschlags geändert. Den Graphen für eine neue Prüfung erneut ausführen.",
  "flowReview.refused.other": "Dieser Vorschlag kann nicht fortgesetzt werden: {reason}",
  "flowReview.notSaved": "Der Vorschlag konnte nicht zur Prüfung gespeichert werden, daher wurden keine nachfolgenden Knoten ausgeführt: {reason}",
  "flowReview.needsModel": "KI-Knoten verwenden das für den Assistenten gewählte Modell. Zum Ausführen dieses Graphen ein Modell wählen oder einen Schlüssel dafür hinterlegen."
} satisfies Catalogue;
