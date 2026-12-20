/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * German labels and descriptions of the feature catalogue, for a host's
 * administration page (`features.json` carries them as `translations.de`).
 * Typed by the catalogue's ids, so a feature or group added without German
 * text fails the type check. Pure data, like `catalogue.ts`.
 */

import type { FeatureGroupId, FeatureId } from './catalogue';

export interface FeatureText { readonly label: string; readonly description: string }

export const FEATURE_GROUPS_DE: Readonly<Record<FeatureGroupId, string>> = {
  files: 'Dateien und Modelle',
  tools: 'Werkzeuge in der 3D-Ansicht',
  view: 'Darstellung und Präsentation',
  check: 'Prüfen und Koordinieren',
  data: 'Daten und Mengen',
  edit: 'Bearbeiten',
  automate: 'Automatisierung',
  ai: 'KI',
  collab: 'Zusammenarbeit',
  export: 'Export',
  privacy: 'Telemetrie und Datenschutz',
  help: 'Hilfe',
  promo: 'Aktionen',
};

export const FEATURE_CATALOGUE_DE: Readonly<Record<FeatureId, FeatureText>> = {
  'files.local': { label: 'Lokale Dateien öffnen',
    description: 'Modelle vom Gerät öffnen und hinzufügen: die Befehle Öffnen und Modell hinzufügen, Ziehen und Ablegen auf den Viewer, Neu laden von der Festplatte und die Liste der zuletzt geöffneten Dateien.' },
  'files.federation-setup': { label: 'Föderationsdateien',
    description: 'Die aktuellen Modelle und ihre Ausrichtung als Datei speichern und eine solche Datei öffnen.' },
  'files.sources': { label: 'Cloud-Speicher',
    description: 'Der Bereich Cloud-Speicher, der Datenumgebungen und Dateidienste verbindet, um Modelle daraus zu öffnen.' },
  'files.oci-registry': { label: 'OCI-Registry',
    description: 'Die Option OCI-Registry in den Einstellungen, OCI-Dateiablagen im Cloud-Speicher und Links, die IFC-Versionen aus einer OCI-Registry öffnen.' },
  'files.samples': { label: 'Beispielmodelle',
    description: 'Das Beispielprojekt und die Ebenen-Demo auf dem Startbildschirm und in leeren Bereichen. Geführte Touren, die das Beispielprojekt laden, fallen ebenfalls weg.' },

  'tools.measure': { label: 'Messen', description: 'Das Werkzeug Messen und der Bereich Messungen.' },
  'tools.section': { label: 'Schnitt', description: 'Das Werkzeug Schnitt: Schnittebenen durch das Modell.' },
  'tools.walk': { label: 'Begehen', description: 'Das Werkzeug Begehen aus der Ich-Perspektive.' },
  'tools.annotate': { label: 'Markieren', description: 'Das Werkzeug Markieren: Markierungen über der 3D-Ansicht.' },

  'view.lens': { label: 'Linsen', description: 'Der Bereich Linsen: Elemente nach Regeln einfärben und filtern.' },
  'view.environment': { label: 'Umgebung', description: 'Der Bereich Umgebung: Himmel, Lichtvorgaben und Sonnenstand.' },
  'view.render': { label: 'Fotorealistisches Rendern', description: 'Das Modell in Live erkunden oder ein Standbild mit Trace verfeinern.' },
  'view.appearance': { label: 'Erscheinungsbild', description: 'Der Bereich Erscheinungsbild: Bilder und Texturen auf Modelloberflächen.' },
  'view.drawings': { label: '2D-Pläne', description: 'Der Bereich Zeichnung: 2D-Grundrisse und -Schnitte, die aus dem Modell erzeugt werden.' },
  'view.presentation': { label: 'Gespeicherte Ansichten und Präsentation', description: 'Der Bereich Präsentation und die Befehle, die eine Ansicht darin speichern.' },
  'view.point-clouds': { label: 'Punktwolken', description: 'Der Bereich Punktwolken: Scans anzeigen und mit dem Modell vergleichen.' },

  'check.compare': { label: 'Modelle vergleichen', description: 'Der Bereich Vergleich: Unterschiede zwischen zwei Modellständen.' },
  'check.bcf': { label: 'BCF-Themen', description: 'Der Bereich BCF: Themen, Kommentare und Ansichtspunkte, auch die Verbindung zu BCF-Servern.' },
  'check.validation': { label: 'Datenprüfung', description: 'Der Bereich Datenprüfung: IDS-Prüfungen und regelbasierte Informationsprüfungen.' },
  'check.ids-authoring': { label: 'IDS erstellen', description: 'Der Bereich IDS Studio zum Schreiben von IDS-Dokumenten.' },
  'check.solar': { label: 'Solaranalyse', description: 'Sonneneinstrahlung, Schattenstunden und Photovoltaikplanung.' },
  'check.clash': { label: 'Kollisionsprüfung', description: 'Der Bereich Kollisionen.' },
  'check.review': { label: 'Prüfbereich', description: 'Der Bereich Review, der die Befunde der Prüfbereiche sammelt.' },
  'check.load-report': { label: 'Ladebericht', description: 'Der Bereich Ladebericht: Geometriediagnose für die geladenen Modelle.' },

  'data.lists': { label: 'Listen', description: 'Der Bereich Listen: Tabellen von Elementen und ihren Eigenschaften.' },
  'data.charts': { label: 'Diagramme', description: 'Der Bereich Diagramme.' },
  'data.schedule': { label: 'Bauablauf', description: 'Der Bereich Terminplan (4D) und seine Befehle.' },
  'data.cost': { label: 'Kosten', description: 'Der Bereich Kosten (5D).' },
  'data.lca': { label: 'Ökobilanz', description: 'Der Bereich Ökobilanz: Materialwirkungen aus einer KBOB-Ausgabe, mit Varianten.' },
  'data.zones': { label: 'Zonen', description: 'Der Bereich Zonen.' },
  'data.documents': { label: 'Dokumente', description: 'Der Bereich Dokument: Berichtsseiten aus Modelldaten.' },
  'data.linked-records': { label: 'Verknüpfte Datensätze', description: 'Der Bereich Verknüpfte Datensätze.' },
  'data.layers': { label: 'IFCX-Ebenen', description: 'Der Bereich Ebenen für geschichtete IFCX-Modelle.' },
  'data.time-series': { label: 'Zeitreihen', description: 'Der Bereich Zeitreihen, der Sensordaten aus einer selbst verbundenen Datenbank liest.' },

  'edit.model': { label: 'Modelldaten bearbeiten',
    description: 'Der Bearbeitungsmodus und alles dahinter: Eigenschaften und Attribute ändern, Elemente erstellen, verschieben und löschen, der Arbeitsbereich Modell, der Reiter Erstellen, Änderungssätze und ein leeres Modell beginnen.' },
  'edit.placement': { label: 'Modelle versetzen',
    description: 'Ein ganzes Modell verschieben und seine Georeferenzierung bearbeiten: der Befehl Versetzen und der Bereich Platzierung.' },

  'automate.scripting': { label: 'Skripte', description: 'Der Bereich Skript und die Skriptvorlagen in der Befehlspalette.' },
  'automate.flows': { label: 'Flows', description: 'Der Bereich Flow: Automatisierung mit Knoten.' },
  'automate.extensions': { label: 'Erweiterungen', description: 'Erweiterungen und Profile installieren und ausführen. Ist es aus, starten installierte Erweiterungen nicht.' },

  'ai.ifcrender': { label: 'IFCRender', description: 'Architekturbilder mit eigenem Gemini-API-Schlüssel erstellen oder eine Ansicht für die Gemini-App vorbereiten.' },
  'ai.assistant': { label: 'KI-Assistent',
    description: 'Jede KI-Funktion: der Bereich Assistent, der KI-Chat im Bereich Skript, „Mit KI besprechen“, die IDS- und Flow-Assistenten, Ideen für Erweiterungen, die lokale Agent-Brücke und die Einstellungen für KI-Schlüssel.' },

  'collab.sessions': { label: 'Live-Sitzungen',
    description: 'Ein Modell in einer Live-Sitzung mit anderen teilen. Braucht zusätzlich einen Server für die Zusammenarbeit.' },

  'export.files': { label: 'Export',
    description: 'Das Modell als Datei speichern: die Exportbefehle im Reiter Datei, in der Befehlspalette und im Elementmenü, der Export eines geänderten Modells, Downloads von positionierten Punktwolken und Splats sowie Downloads aus Skripten und Erweiterungen.' },

  'privacy.analytics': { label: 'Produktanalyse',
    description: 'Anonyme Nutzungsanalyse an den im Build eingestellten Analysedienst und die Einstellung, mit der jemand widerspricht.' },
  'privacy.vercel-analytics': { label: 'Analyseskript des Hostings', description: 'Das Seitenaufruf-Skript der Hosting-Plattform.' },
  'privacy.notice': { label: 'Datenschutzhinweis', description: 'Der Hinweis beim ersten Besuch zum lokalen Aktionsprotokoll und zur Analyse.' },
  'privacy.third-party': { label: 'Dienste Dritter',
    description: 'Dienste außerhalb der Installation, die der Viewer selbst nutzt: die Symbolschrift, Kartenkacheln für georeferenzierte Modelle, der Reiter buildingSMART Data Dictionary (über den Proxy der Installation) und der 3D-Weltkontext.' },

  'help.tours': { label: 'Geführte Touren', description: 'Die interaktiven Touren, ihre Einladungen und der Lernbereich.' },
  'promo.year-one-film': { label: 'Geburtstagsfilm von IFClite',
    description: 'Die zeitlich begrenzte Einladung zum Musikvideo zum ersten Geburtstag auf dem leeren Startbildschirm.' },
  'help.product-links': { label: 'Links zum Produkt',
    description: 'Links aus dem Viewer hinaus: zur ifc-lite-Website und zu ihrer Seite für KI-Assistenten sowie die Bitte, das Projekt auf GitHub zu markieren.' },
};
