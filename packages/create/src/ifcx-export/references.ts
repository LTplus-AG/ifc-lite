/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ExportClassification, ExportProduct } from '@ifc-lite/ifcx';
import { roleGuid } from './identity.js';
import type { Fault } from './properties.js';
import { isTooLong } from './settable-attributes.js';
import { list, str, type StepRecords, type StepToken } from './step-records.js';

type Library = NonNullable<ExportProduct['library']>;

/** Why an entity with these references may not be written. */
export function referenceFault(library: Library | undefined, classifications: readonly ExportClassification[] = []): Fault | undefined {
  const long = classifications.find(({ system, version = '', code }) => [system, version, code].some(isTooLong));
  if (long) return { code: 'stringLength', message: `Its classification ${long.index} has a system, version or code of more than 255 characters` };
  return library && isTooLong(library.definition) ? { code: 'stringLength', message: 'The id of its definition has more than 255 characters' } : undefined;
}

const optional = (value: string | undefined): StepToken | undefined => (value === undefined ? undefined : str(value));

/** Classification systems, their entries and libraries, each written once. */
export class ReferenceWriter {
  private readonly shared = new Map<string, StepToken>();

  constructor(private readonly records: StepRecords) {}

  classify(anchor: string, entity: StepToken, classifications: readonly ExportClassification[]): void {
    for (const { index, system, version, code, uri } of classifications) {
      const source = this.once('IfcClassification', { Edition: optional(version), Name: str(system) });
      this.records.add('IfcRelAssociatesClassification', {
        GlobalId: roleGuid(anchor, `#classification/${index}`), RelatedObjects: list([entity]),
        RelatingClassification: this.once('IfcClassificationReference', { Location: optional(uri), Identification: str(code), ReferencedSource: source }),
      });
    }
  }

  /** Associate an entity with the definition it is made from. */
  library(anchor: string, entity: StepToken, { definition, digest, uri }: Library): void {
    this.records.add('IfcRelAssociatesLibrary', {
      GlobalId: roleGuid(anchor, '#library'), RelatedObjects: list([entity]),
      RelatingLibrary: this.once('IfcLibraryReference', { Location: optional(uri), Identification: str(definition), Description: str(digest) }),
    });
  }

  private once(name: string, attributes: Readonly<Record<string, StepToken | undefined>>): StepToken {
    const key = JSON.stringify([name, attributes]);
    let entity = this.shared.get(key);
    if (!entity) this.shared.set(key, entity = this.records.add(name, attributes));
    return entity;
  }
}
