// SPDX-License-Identifier: MPL-2.0

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compareStep } from './compare.mjs';
import { compareIfcx } from './ifcx-compare.mjs';
import { byteView, indexStep, StepReadError } from './records.mjs';
import { chooseProperties, comparePropertyEdit } from './property.mjs';

const [workspace, root, rawEntry] = process.argv.slice(2);
const entry = JSON.parse(rawEntry);
const load = (name, entry = 'index') => import(pathToFileURL(join(workspace, 'packages', name, 'dist', `${entry}.js`)).href);
const fail = (cause, error) => ({ status: 'fail', cause, detail: error?.message });
const blocked = (cause) => ({ status: 'blocked', cause });

async function probe() {
  const bytes = await readFile(join(root, entry.path));
  if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256) return { input: blocked('fixture digest mismatch') };
  const parser = await load('parser');
  // The CLI convert route validates STEP before schema conversion.
  if (/\.ifcx$/i.test(entry.path)) return { ifcxViaIfc4: await reverseAttempt(parser, bytes) };

  let store, source;
  try {
    source = await parser.validateStepInput(bytes, entry.path);
    const buffer = source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
    store = await new parser.IfcParser().parseColumnar(buffer);
    parser.assertParsedEntities(store, source, entry.path);
  } catch (error) { return { input: fail('STEP loader refused input', error) }; }

  const { StepExporter } = await load('export', 'step-exporter');
  const options = { schema: store.schemaVersion, preserveSource: true };
  let save;
  try {
    const start = performance.now();
    const output = new StepExporter(store).export(options).content;
    save = { ...compareStep(source, output, { allowRenumbering: false }), exportMs: performance.now() - start,
      originalBytesIdentical: Buffer.compare(bytes, output) === 0 };
  } catch (error) { save = fail('STEP writer threw', error); }

  let property;
  try {
    const model = indexStep(byteView(source));
    const { decodeIfcString } = await load('encoding');
    const targets = model.duplicateIds.size ? [] : chooseProperties(model, decodeIfcString);
    if (model.duplicateIds.size) property = blocked('source repeats entity ids');
    if (targets.length > 0) {
      const { MutablePropertyView } = await load('mutations');
      const { PropertyValueType } = await load('data');
      const view = new MutablePropertyView(null, 'roundtrip-probe');
      view.setOnDemandExtractor((id) => parser.extractPropertiesOnDemand(store, id));
      const target = targets.find(({ hostId, psetName, propName }) => {
        const effectiveSet = view.getForEntity(hostId).filter((set) => set.name === psetName);
        return effectiveSet.length === 1
          && effectiveSet[0].properties.filter((prop) => prop.name === propName).length === 1;
      });
      if (target) {
        const { hostId, psetName, propName } = target;
        const sourceStamp = model.timestamp ? model.text.slice(model.timestamp[0], model.timestamp[1]) : '';
        const timeStamp = sourceStamp === "'2099-01-02T03:04:05'" ? '2099-01-02T03:04:06' : '2099-01-02T03:04:05';
        view.setProperty(hostId, psetName, propName, target.edit.value, PropertyValueType[target.edit.valueType]);
        property = comparePropertyEdit(model, new StepExporter(store, view).export({ ...options, timeStamp }).content, target, timeStamp);
      } else {
        property = blocked('property view does not resolve one set and member for any private target');
      }
    }
    property ??= { status: 'n/a', cause: 'no private string or boolean IfcPropertySingleValue in a property set' };
  } catch (error) {
    property = error instanceof StepReadError
      ? blocked('property probe cannot frame source')
      : fail('property edit or writer threw', error);
  }

  let ifc4ViaIfcx;
  if (store.schemaVersion === 'IFC4') {
    try {
      const { Ifc5Exporter } = await load('export', 'ifc5-exporter');
      const { exportIfcxToStep } = await load('export', 'ifcx-to-step');
      const { parseIfcx } = await load('ifcx');
      const start = performance.now();
      const { content } = new Ifc5Exporter(store).export({
        preserveStep: true,
        includeGeometry: false,
        prettyPrint: false,
      });
      const ifcxBytes = new TextEncoder().encode(content);
      const parsedIfcx = await parseIfcx(ifcxBytes.buffer);
      const reconstructed = exportIfcxToStep(ifcxBytes);
      const roundtripMs = performance.now() - start;
      const compared = compareStep(source, reconstructed.content, { allowRenumbering: false });
      ifc4ViaIfcx = {
        ...compared,
        ...(compared.status === 'pass' && !compared.headerEqual ? fail('STEP header changed') : {}),
        ifcxEntityCount: parsedIfcx.entityCount,
        ifcxBytes: ifcxBytes.byteLength,
        roundtripMs,
      };
    } catch (error) {
      ifc4ViaIfcx = fail('IFC4->IFCX->IFC4 roundtrip threw', error);
    }
  }
  return { schema: store.schemaVersion, save, property, ifc4ViaIfcx };
}

async function reverseAttempt(parser, bytes) {
  try {
    const { exportIfcxToStep } = await load('export', 'ifcx-to-step');
    const { Ifc5Exporter } = await load('export', 'ifc5-exporter');
    const { composeIfcx } = await load('ifcx');
    const start = performance.now();
    const step = exportIfcxToStep(bytes);
    const validStep = await parser.validateStepInput(step.content, 'IFCX->IFC4 intermediate');
    const buf = validStep.buffer.slice(validStep.byteOffset, validStep.byteOffset + validStep.byteLength);
    const store = await new parser.IfcParser().parseColumnar(buf);
    parser.assertParsedEntities(store, validStep, 'IFCX->IFC4 intermediate');
    const restored = new Ifc5Exporter(store).export({
      preserveStep: true,
      prettyPrint: false,
    });
    const roundtripMs = performance.now() - start;
    return {
      ...compareIfcx(bytes, restored.content, { composeIfcx }),
      ifc4EntityCount: store.entityCount,
      ifc4Bytes: step.content.byteLength,
      roundtripMs,
    };
  } catch (error) {
    return fail('IFCX->IFC4->IFCX roundtrip threw', error);
  }
}

const write = console.log;
console.log = console.warn = console.debug = console.info = (...values) => console.error(...values);
try {
  write(JSON.stringify(await probe()));
} catch (error) {
  write(JSON.stringify({ input: fail(error.code === 'ENOENT' ? 'fixture or build missing' : 'probe error', error) }));
}
