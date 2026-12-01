/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Catalogue } from '../../registry';

export const assistantPackChecksDe = {
  "assistantSources.duplicates.title": "Doppelte Bauteile",
  "assistantSources.duplicates.description": "Beim Duplikatscan gefundene Sätze übereinstimmender oder überlappender Kopien.",
  "assistantSources.duplicates.rows": "Jede Zeile ist eine Gruppe deckungsgleicher Bauteile, kein einzelnes Paar.",
  "assistantSources.duplicates.unavailable": "Bei der Erfassung lag kein Duplikatsuchergebnis vor. „Duplikate suchen“ in der Kollisionsprüfung ausführen und die Nachweise aktualisieren.",
  "assistantSources.duplicates.suggestSummary": "Die Duplikatgruppen und die betroffenen Bauteiltypen zusammenfassen",
  "assistantSources.duplicates.suggestCleanup": "Welche Duplikatgruppen wirken wie exakte Kopien, die zuerst entfernt werden sollten?",
  "assistantSources.duplicates.pickSets": {"one": "{count} Duplikatsatz", "other": "{count} Duplikatsätze"},
  "assistantSources.manualChecklist.title": "Manuelle Checkliste",
  "assistantSources.manualChecklist.description": "Die geöffnete manuelle Checkliste und die Bewertungen, die Prüfer für jedes geladene Modell erfasst haben.",
  "assistantSources.manualChecklist.rows": "Jede Zeile ist ein Checklistenpunkt für ein Modell, mit der Bewertung des Prüfers oder noch ohne Bewertung.",
  "assistantSources.manualChecklist.unavailable": "Bei der Erfassung war keine manuelle Checkliste geöffnet. In der Datenvalidierung eine öffnen oder erstellen und die Nachweise aktualisieren.",
  "assistantSources.manualChecklist.suggestSummary": "Den Fortschritt der Checkliste und die fehlgeschlagenen Punkte zusammenfassen",
  "assistantSources.manualChecklist.suggestOpen": "Welche Fragen sind noch unbeantwortet und was sollte als nächstes überprüft werden?",
  "assistantSources.manualChecklist.pickItems": {"one": "{count} Eintrag", "other": "{count} Einträge"},
  "assistantSources.manualChecklist.pickNone": "Keine Checkliste geöffnet",
  "assistantSources.lens.description": "Anzahl der Bauteile, auf die jede Regel der aktiven Linse zutrifft, mit Beispielen.",
  "assistantSources.lens.rows": "Jede Zeile ist eine Linsenregel oder ein Farbzuordnungswert mit der zugehörigen Trefferzahl.",
  "assistantSources.lens.unavailable": "Bei der Erfassung war keine ausgewertete Linse aktiv. Eine Linse aktivieren und die Nachweise aktualisieren.",
  "assistantSources.lens.suggestSummary": "Erklären, was die aktive Linse zeigt und welche Regeln auf die meisten Bauteile zutreffen",
  "assistantSources.lens.pickRules": {"one": "{name} · {count} Regel", "other": "{name} · {count} Regeln"},
  "assistantSources.lens.pickNone": "Keine Linse aktiv",
  "assistantSources.lens.pickPending": "Wird ausgewertet…",
  "assistantSources.bcf.description": "Themen des geladenen BCF-Projekts: Status, Priorität, Zuordnung und referenzierte Bauteile.",
  "assistantSources.bcf.rows": "Jede Zeile ist ein BCF-Thema. Kommentartexte und Momentaufnahmen sind nicht enthalten.",
  "assistantSources.bcf.unavailable": "Bei der Erfassung wurde kein BCF-Projekt geladen. BCF-Themen öffnen oder erstellen und die Nachweise aktualisieren.",
  "assistantSources.bcf.suggestSummary": "Die offenen Themen nach Status und Priorität zusammenfassen",
  "assistantSources.bcf.suggestPriorities": "Welche Themen sollten zuerst gelöst werden und wem werden sie zugewiesen?",
  "assistantSources.bcf.pickTopics": {"one": "{count} Thema", "other": "{count} Themen"},
  "assistantSources.bcf.pickNone": "Kein BCF-Projekt",
} satisfies Catalogue;
