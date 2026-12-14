/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Generated TypeScript table emitters for `generate-ifc-schema`. Keeps emitted
 * file headers, table codec sections, and stdout counts byte-identical.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { DECODER_IMPORT, tableModuleSection } from './schema-table-module.js';
import type {
  AttrRow,
  ClassInfo,
  DataTypeRow,
  IfcVersion,
  PartOfRelation,
  PsetInfo,
} from './generate-ifc-schema-cs.js';

const HEADER =
  '/* This Source Code Form is subject to the terms of the Mozilla Public\n' +
  ' * License, v. 2.0. If a copy of the MPL was not distributed with this\n' +
  ' * file, You can obtain one at https://mozilla.org/MPL/2.0/. */\n\n' +
  '/**\n' +
  ' * Auto-generated from `scripts/upstream/SchemaInfo.*.g.cs` (buildingSMART/\n' +
  ' * IDS-Audit-tool, MIT). Do not edit by hand — regenerate via\n' +
  ' *   pnpm --filter @ifc-lite/data run generate:ifc-schema\n' +
  ' */\n\n';

export const VERSION_KEY: Record<IfcVersion, string> = {
  Ifc2x3: 'IFC2X3',
  Ifc4: 'IFC4',
  Ifc4x3: 'IFC4X3',
};

function versionKey(v: IfcVersion): string {
  return VERSION_KEY[v];
}

function ts(value: unknown): string {
  return JSON.stringify(value);
}

/** Emit per-version IFC entity metadata tables (`entities-<version>.ts`). */
export function emitEntities(
  outDir: string,
  classes: Record<IfcVersion, ClassInfo[]>,
  objectTypes: Record<IfcVersion, [string, string][]>
): void {
  for (const [v, list] of Object.entries(classes) as [IfcVersion, ClassInfo[]][]) {
    const otMap = new Map(objectTypes[v]);
    const lines: string[] = [];
    lines.push(HEADER);
    lines.push("import type { IfcEntityInfo } from '../types.js';");
    lines.push(DECODER_IMPORT);
    const table = list.map((c) => {
      const objType = otMap.get(c.name.toUpperCase());
      return {
        name: c.name,
        parent: c.parent || undefined,
        abstract: c.abstract,
        predefinedTypes: c.predefinedTypes,
        attributes: c.attributes,
        source: c.source || undefined,
        ...(objType ? { typeEntity: objType } : {}),
      };
    });
    lines.push(tableModuleSection(`ENTITIES_${VERSION_KEY[v]}`, 'readonly IfcEntityInfo[]', table));
    fs.writeFileSync(
      path.join(outDir, `entities-${v.toLowerCase()}.ts`),
      lines.join('\n')
    );
    console.log(
      `  entities-${v.toLowerCase()}.ts — ${list.length} entities`
    );
  }
}

/** Emit per-version IFC property set tables (`psets-<version>.ts`). */
export function emitPropertySets(
  outDir: string,
  psets: Record<IfcVersion, PsetInfo[]>
): void {
  for (const [v, list] of Object.entries(psets) as [IfcVersion, PsetInfo[]][]) {
    const lines: string[] = [];
    lines.push(HEADER);
    lines.push("import type { IfcPropertySetInfo } from '../types.js';");
    lines.push(DECODER_IMPORT);
    const table = list.map((p) => ({
      name: p.name,
      applicableEntities: p.applicableEntities,
      properties: p.properties.map((prop) => ({
        name: prop.name,
        kind: prop.kind,
        ...(prop.dataType ? { dataType: prop.dataType } : {}),
        ...(prop.enumeration ? { enumeration: prop.enumeration } : {}),
      })),
    }));
    lines.push(tableModuleSection(`PROPERTY_SETS_${VERSION_KEY[v]}`, 'readonly IfcPropertySetInfo[]', table));
    fs.writeFileSync(
      path.join(outDir, `psets-${v.toLowerCase()}.ts`),
      lines.join('\n')
    );
    const totalProps = list.reduce((n, p) => n + p.properties.length, 0);
    console.log(
      `  psets-${v.toLowerCase()}.ts — ${list.length} psets, ${totalProps} properties`
    );
  }
}

/** Emit `partof-relations.ts` with per-version IDS partOf tables. */
export function emitPartOfRelations(
  outDir: string,
  relations: Record<IfcVersion, PartOfRelation[]>
): void {
  const lines: string[] = [HEADER];
  lines.push("import type { PartOfRelationInfo } from '../types.js';\n");
  for (const [v, list] of Object.entries(relations) as [IfcVersion, PartOfRelation[]][]) {
    lines.push(
      `export const PART_OF_RELATIONS_${VERSION_KEY[v]}: readonly PartOfRelationInfo[] = [`
    );
    for (const r of list) {
      lines.push(
        `  { relation: ${ts(r.relation)}, owner: ${ts(r.owner)}, member: ${ts(r.member)} },`
      );
    }
    lines.push('];\n');
  }
  fs.writeFileSync(path.join(outDir, 'partof-relations.ts'), lines.join('\n'));
  console.log(
    `  partof-relations.ts — ${Object.values(relations).reduce((n, l) => n + l.length, 0)} relations`
  );
}

/** Emit `data-types.ts` mapping IFC dataType names to XSD backing types. */
export function emitDataTypes(outDir: string, rows: DataTypeRow[]): void {
  const lines: string[] = [HEADER];
  lines.push("import type { IfcDataTypeInfo } from '../types.js';");
  lines.push(DECODER_IMPORT);
  const table = rows.map((r) => ({ name: r.name, versions: r.versions.map(versionKey), backingType: r.backingType }));
  lines.push(tableModuleSection('IFC_DATA_TYPES', 'readonly IfcDataTypeInfo[]', table));
  fs.writeFileSync(path.join(outDir, 'data-types.ts'), lines.join('\n'));
  console.log(`  data-types.ts — ${rows.length} dataTypes`);
}

/** Emit `attributes.ts` aggregating attribute slots and XSD type unions per version. */
export function emitAttributes(outDir: string, rows: Record<IfcVersion, AttrRow[]>): void {
  const lines: string[] = [HEADER];
  lines.push("import type { IfcAttributeInfo } from '../types.js';");
  lines.push(DECODER_IMPORT);
  for (const [v, list] of Object.entries(rows) as [IfcVersion, AttrRow[]][]) {
    // Aggregate per-attribute (name → {entities, hasSimpleValue, hasComplex,
    // xsdTypesByEntity}). The same name can appear with both kinds and
    // with different XSD type unions across different entities; we
    // collect the union per (name, entity) by accumulating every call
    // that mentions the entity.
    const merged = new Map<
      string,
      {
        entitiesWithValue: Set<string>;
        entitiesWithoutValue: Set<string>;
        xsdTypesByEntity: Map<string, Set<string>>;
      }
    >();
    for (const r of list) {
      let m = merged.get(r.name);
      if (!m) {
        m = {
          entitiesWithValue: new Set(),
          entitiesWithoutValue: new Set(),
          xsdTypesByEntity: new Map(),
        };
        merged.set(r.name, m);
      }
      const set = r.hasSimpleValue
        ? m.entitiesWithValue
        : m.entitiesWithoutValue;
      for (const e of r.entities) set.add(e);
      // Attach the row's XSD type union to every entity it lists.
      // Same (attr, entity) pair may appear in multiple calls; we
      // accumulate the union across them so the generated map captures
      // every type the slot legitimately accepts in this version.
      if (r.xsdTypes.length > 0) {
        for (const e of r.entities) {
          let s = m.xsdTypesByEntity.get(e);
          if (!s) {
            s = new Set();
            m.xsdTypesByEntity.set(e, s);
          }
          for (const t of r.xsdTypes) s.add(t);
        }
      }
    }
    const table = [...merged].map(([name, info]) => ({
      name,
      simpleValueEntities: [...info.entitiesWithValue].sort(),
      complexEntities: [...info.entitiesWithoutValue].sort(),
      xsdTypesByEntity: Object.fromEntries(
        [...info.xsdTypesByEntity.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([entity, types]) => [entity, [...types].sort()])
      ),
    }));
    lines.push(tableModuleSection(`ATTRIBUTES_${VERSION_KEY[v]}`, 'readonly IfcAttributeInfo[]', table));
  }
  fs.writeFileSync(path.join(outDir, 'attributes.ts'), lines.join('\n'));
  console.log('  attributes.ts — emitted');
}
