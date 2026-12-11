# German glossary for the viewer

Rules for every string in `locales/de/*.ts`. `german-glossary.test.ts` enforces them.

## Address no one

The viewer never addresses the reader, neither formally ("Sie") nor informally ("du").

| Instead of | Write |
|---|---|
| Wählen Sie eine Datei. | Datei wählen. |
| Klicken Sie auf Speichern. | Auf Speichern klicken. |
| Sie können X exportieren. | X lässt sich exportieren. |
| Ihr Modell | das Modell |
| Möchten Sie fortfahren? | Fortfahren? |
| Warten Sie, bis … | Bitte warten, bis … |

- A capitalised "Sie" or "Ihre" that means *they*, *it* or *their* and points back to a noun is fine ("Die Wände … Sie sind keine Extrusionen"). The test names each such string.
- One's own name in a list of session peers reads "{name} (ich)".
- The chat labels one's own messages "Ich".

## One term per concept

| English | German | Not |
|---|---|---|
| element (a building element) | Bauteil, Bauteile | Element, Entität, Objekt |
| entity (an IFC entity) | Entität | |
| clash detection | Kollisionsprüfung | Kollisionserkennung |
| evidence | Nachweis, Nachweise | Beleg, Beweis |
| receipt | Beleg | |
| panel | Bereich | Panel, Bedienfeld |
| shared session | geteilte Sitzung | gemeinsame / freigegebene Sitzung |

- "Element", "Objekt" or "Entität" are right only where the English itself says something else, such as *item*, *object* or *entity*. The test lists those strings with their reason.
- The product is "IFClite" in every locale. Package names, CLI commands and domains keep their lowercase `ifc-lite`.
