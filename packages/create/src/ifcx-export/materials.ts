/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ExportElement, ExportMaterial, ExportScene, ExportType } from '@ifc-lite/ifcx';
import { roleGuid } from './identity.js';
import type { Fault } from './properties.js';
import { isTooLong } from './settable-attributes.js';
import type { shapesOf } from './shapes.js';
import { list, str, type StepRecords, type StepToken } from './step-records.js';

/** What an entity is made of: one material, or one for each part of its body that has one. */
export interface MaterialUse {
  part: string | undefined;
  /** Node of the material, `undefined` for a part without one. */
  path: string | undefined;
}

type Report = (path: string, message: string) => void;

/** The names IFC gives to the parts of a window or a door that a material can be stated for. */
const OPENING_PARTS = new Set(['Lining', 'Framing', 'Glazing']);

/** The material nodes of a scene that an entity can be made of. */
export class Materials {
  private readonly reported = new Set<string>();

  constructor(private readonly materials: ExportScene['materials'], private readonly report: Report) {}

  /** The materials of the parts of the body, else that of the element, else that of its type. */
  of(element: ExportElement, shapes: ReturnType<typeof shapesOf>, type: ExportType | undefined, report: Report): MaterialUse[] {
    for (const { identifier, parts } of shapes) {
      if (identifier === 'Body') continue;
      for (const { mesh } of parts) if (mesh.material !== undefined) report(mesh.path, `The material of ${mesh.name} is not written, since only a body is made of one`);
    }
    const parts = shapes.filter(({ identifier }) => identifier === 'Body').flatMap(shape => shape.parts)
      .map(({ mesh, part }) => ({ mesh, use: { part, path: this.usable(mesh.path, mesh.material, report) } }));
    const own = this.usable(element.path, element.material, report);
    if (!parts.some(({ use }) => use.path !== undefined)) {
      for (const { mesh: { path, name, ownMaterial } } of parts) {
        if (ownMaterial === 'possible') report(path, `${name} may have the material of a child, which the file does not name`);
        if (ownMaterial === 'stated') report(path, `${name} gets no material, since the file does not name the one that it was made with`);
      }
      if (parts.some(({ mesh }) => mesh.ownMaterial === 'stated')) {
        if (own !== undefined) this.loseOwn(element.path, own, report);
        return [];
      }
      const path = own ?? this.usable(type?.path, type?.material, report);
      return path === undefined ? [] : [{ part: undefined, path }];
    }
    for (const { mesh, use } of parts) {
      if (use.path === undefined) report(mesh.path, `${mesh.part ?? mesh.name} names no material, and gets none beside the other parts`);
    }
    if (own !== undefined && !parts.every(({ use }) => use.path === own)) {
      this.loseOwn(element.path, own, report);
    }
    return parts.map(({ use }) => use);
  }

  private loseOwn(path: string, material: string, report: Report): void {
    report(path, `Its material ${this.name(material)} is not written, since its parts have materials of their own`);
  }

  /** The material a node names, `undefined` when that is none an entity can have. */
  usable(path: string | undefined, material: string | undefined, report?: Report): string | undefined {
    if (path === undefined || material === undefined || this.materials.get(material)?.code !== undefined) return material;
    report?.(path, `The material ${material} is not written, since it is no material or has no code`);
    return undefined;
  }

  name(path: string): string {
    return this.materials.get(path)?.code?.slice(0, 60) ?? path;
  }

  /** Why the entity that uses them may not be written. */
  fault(uses: readonly MaterialUse[]): Fault | undefined {
    const long = uses.find(({ path }) => path !== undefined && isTooLong(this.materials.get(path)!.code!));
    return long && { code: 'stringLength', message: `The code of its material ${long.path} has more than 255 characters` };
  }

  /** Name each material that is in no entity. */
  finish(written: ReadonlySet<string>): void {
    for (const path of this.materials.keys()) if (!written.has(path)) this.lose(path, 'The material is not written, since nothing in the export is made of it');
  }

  /** Record a material loss once across every entity that shares a mesh or type. */
  lose(path: string, message: string): void {
    // A mesh serves every element that shows it.
    const key = `${path} ${message}`;
    if (!this.reported.has(key)) this.report(path, message);
    this.reported.add(key);
  }
}

/** Write each material once, and associate types and occurrences with them. */
export class MaterialWriter {
  private readonly entities = new Map<string, StepToken>();

  constructor(private readonly records: StepRecords, private readonly materials: ExportScene['materials'], private readonly report: Report) {}

  get written(): ReadonlySet<string> {
    return new Set(this.entities.keys());
  }

  associate(anchor: string, entity: StepToken, className: string, uses: readonly MaterialUse[]): void {
    if (!uses.length) return;
    const [first] = uses;
    const isOne = uses.every(({ path }) => path === first.path);
    this.records.add('IfcRelAssociatesMaterial', {
      GlobalId: roleGuid(anchor, '#material'), RelatedObjects: list([entity]),
      RelatingMaterial: isOne ? this.material(first.path!) : this.constituents(anchor, className, uses),
    });
  }

  private constituents(anchor: string, className: string, uses: readonly MaterialUse[]): StepToken {
    const constituents = uses.flatMap(({ part, path }) => {
      if (path === undefined) return [];
      if (/^Ifc(?:Window|Door)/.test(className) && !OPENING_PARTS.has(part ?? '')) {
        this.report(anchor, `IFC has no name for the part ${part ?? 'Body'} of a window or door, so a reader may not know what its material is for`);
      }
      return this.records.add('IfcMaterialConstituent', { Name: part === undefined ? undefined : str(part), Material: this.material(path) });
    });
    return this.records.add('IfcMaterialConstituentSet', { MaterialConstituents: list(constituents) });
  }

  private material(path: string): StepToken {
    let entity = this.entities.get(path);
    if (!entity) {
      const { code, uri } = this.materials.get(path) as ExportMaterial & { code: string };
      this.entities.set(path, entity = this.records.add('IfcMaterial', { Name: str(code) }));
      if (uri !== undefined) {
        this.records.add('IfcExternalReferenceRelationship', {
          RelatingReference: this.records.add('IfcLibraryReference', { Location: str(uri), Identification: str(code) }), RelatedResourceObjects: list([entity]),
        });
      }
    }
    return entity;
  }
}
