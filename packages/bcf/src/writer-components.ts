/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * BCF viewpoint `<Components>` XML serialization helpers.
 */

import type {
  BCFComponents,
  BCFComponent,
  BCFVisibility,
  BCFViewSetupHints,
  BCFColoring,
} from './types.js';
import { escapeXml } from './xml-text.js';

/**
 * Write components XML
 *
 * BCF 2.1 schema order (MUST follow this order):
 * 1. ViewSetupHints (optional)
 * 2. Selection (optional)
 * 3. Visibility (REQUIRED)
 * 4. Coloring (optional)
 */
export function writeComponents(components: BCFComponents, version: '2.1' | '3.0'): string {
  let content = `\n  <Components>`;

  // 1. Write ViewSetupHints (2.1 only -- see writeVisibility for the 3.0
  // placement, which is inside <Visibility> instead of here).
  if (version === '2.1' && components.visibility?.viewSetupHints) {
    content += writeViewSetupHintsElement(components.visibility.viewSetupHints);
  }

  // 2. Write selection (before visibility per schema)
  if (components.selection && components.selection.length > 0) {
    content += `\n    <Selection>`;
    for (const component of components.selection) {
      content += writeComponent(component);
    }
    content += `\n    </Selection>`;
  }

  // 3. Write visibility (REQUIRED by schema)
  content += writeVisibility(components.visibility, version);

  // 4. Write coloring
  if (components.coloring && components.coloring.length > 0) {
    content += `\n    <Coloring>`;
    for (const coloring of components.coloring) {
      content += writeColoringEntry(coloring, version);
    }
    content += `\n    </Coloring>`;
  }

  content += `\n  </Components>`;
  return content;
}

/** Write the `<ViewSetupHints>` element itself (attributes only, no children). */
function writeViewSetupHintsElement(hints: BCFViewSetupHints, indent = '    '): string {
  let content = `\n${indent}<ViewSetupHints`;
  if (hints.spacesVisible !== undefined) {
    content += ` SpacesVisible="${hints.spacesVisible}"`;
  }
  if (hints.spaceBoundariesVisible !== undefined) {
    content += ` SpaceBoundariesVisible="${hints.spaceBoundariesVisible}"`;
  }
  if (hints.openingsVisible !== undefined) {
    content += ` OpeningsVisible="${hints.openingsVisible}"`;
  }
  content += `/>`;
  return content;
}

/**
 * Write visibility XML
 *
 * Per BCF 2.1 schema (v2_1/visinfo.xsd):
 * - Visibility is REQUIRED inside Components
 * - DefaultVisibility attribute defaults to false
 * - Exceptions contains Component elements (entities to show/hide opposite of default)
 * - ViewSetupHints is NOT inside Visibility -- it is a sibling of Visibility
 *   at Components level (written by {@link writeComponents} instead)
 *
 * BCF 3.0 moved it: v3_0/visinfo.xsd's `ComponentVisibility` complexType is a
 * sequence of `ViewSetupHints` (optional) then `Exceptions` (optional), and
 * 3.0's `Components` complexType only allows exactly Selection/Visibility/
 * Coloring as children -- so for 3.0, ViewSetupHints must be the FIRST child
 * of `<Visibility>`, not a Components-level sibling.
 */
function writeVisibility(visibility: BCFVisibility | undefined, version: '2.1' | '3.0'): string {
  // Default visibility to true (show all) if not specified
  const defaultVis = visibility?.defaultVisibility ?? true;

  let content = `\n    <Visibility DefaultVisibility="${defaultVis}">`;

  if (version === '3.0' && visibility?.viewSetupHints) {
    content += writeViewSetupHintsElement(visibility.viewSetupHints, '      ');
  }

  if (visibility?.exceptions && visibility.exceptions.length > 0) {
    content += `\n      <Exceptions>`;
    for (const component of visibility.exceptions) {
      content += writeComponent(component, '        ');
    }
    content += `\n      </Exceptions>`;
  }

  content += `\n    </Visibility>`;
  return content;
}

/**
 * Write a single component XML
 *
 * Per BCF 2.1 schema:
 * - IfcGuid is an ATTRIBUTE (required for IFC objects)
 * - OriginatingSystem is a child ELEMENT (optional)
 * - AuthoringToolId is a child ELEMENT (optional)
 */
function writeComponent(component: BCFComponent, indent = '      '): string {
  const hasChildren = component.originatingSystem || component.authoringToolId;

  let content = `\n${indent}<Component`;

  if (component.ifcGuid) {
    content += ` IfcGuid="${escapeXml(component.ifcGuid)}"`;
  }

  if (hasChildren) {
    content += `>`;
    if (component.originatingSystem) {
      content += `\n${indent}  <OriginatingSystem>${escapeXml(component.originatingSystem)}</OriginatingSystem>`;
    }
    if (component.authoringToolId) {
      content += `\n${indent}  <AuthoringToolId>${escapeXml(component.authoringToolId)}</AuthoringToolId>`;
    }
    content += `\n${indent}</Component>`;
  } else {
    content += `/>`;
  }

  return content;
}

/**
 * Write coloring entry XML
 *
 * Containment differs between versions (v2_1/visinfo.xsd's `ComponentColoring`
 * vs v3_0/visinfo.xsd's `ComponentColoring`): 2.1 nests `<Component>` entries
 * directly under `<Color>`; 3.0 adds one more wrapping level, an inner
 * `<Components>` element (distinct from the outer per-viewpoint `<Components>`
 * written by {@link writeComponents}) holding the `<Component>` entries.
 */
function writeColoringEntry(coloring: BCFColoring, version: '2.1' | '3.0'): string {
  let content = `\n      <Color Color="${escapeXml(coloring.color)}">`;
  if (version === '3.0') content += `\n        <Components>`;
  for (const component of coloring.components) {
    content += writeComponent(component, version === '3.0' ? '          ' : '        ');
  }
  if (version === '3.0') content += `\n        </Components>`;
  content += `\n      </Color>`;
  return content;
}
