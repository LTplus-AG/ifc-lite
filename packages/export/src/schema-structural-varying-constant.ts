/* SPDX-License-Identifier: MPL-2.0 */
/** Matches rust/export/src/schema_structural_varying_constant.rs (#11354). */
import { structuralLoss } from './export-warning-details.js';
import { holdsValue } from './step-comment-skip.js';
import type { StructuralRewrite } from './schema-converter-structural-source.js';

/** The slots a configuration would have held, with the words the warning uses. */
const OMITTED_SLOTS = [
  { slot: 12, attribute: 'VaryingAppliedLoadLocation', words: 'varying locations' },
  { slot: 13, attribute: 'SubsequentAppliedLoads', words: 'subsequent loads' },
] as const;
const lossFor = (words: readonly string[]): string => `The retained varying structural action has no complete load configuration; its ${words.join(' and ')} were omitted (#11037).`;

export function unusableAppliedLoad(id: number, entity: string): Error {
  return new Error(`Cannot convert #${id} (${entity}) to IFC4: the constant action has no usable AppliedLoad (#11354).`);
}

/**
 * The constant IFC4 action an IFC2X3 varying action is written as when its
 * locations and subsequent loads cannot be written as an IfcStructuralLoadConfiguration
 * (#11037): the initial load stays, PredefinedType is CONST. The one home of
 * that fallback, for the edited or subset export (`finishEffectiveVarying`) and the
 * full one (`StructuralVarying.constant`), so the two cannot drift.
 *
 * `args` are the 14 IFC2X3 attributes. `load` is whether AppliedLoad names an
 * eligible direct load. `carried`: a 'Causes' relationship holds the CausedBy.
 * `dropped` names what the loss preview reports (#11354): the omitted slots that
 * held a value, and AppliedLoad when it held one that is no load.
 */
export function constantAction(target: string, entity: string, args: readonly string[], load: boolean, carried: boolean): StructuralRewrite {
  const omitted = OMITTED_SLOTS.filter((o) => holdsValue(args[o.slot]));
  // Reported only when a slot held a value, and naming only those (#11354).
  const losses = omitted.length ? [structuralLoss('structConfig', lossFor(omitted.map((o) => o.words)), {
    attributes: omitted.map((o) => o.attribute).join(', '),
  })] : [];
  if (!carried && holdsValue(args[10])) losses.push(
    structuralLoss('structSlot', `${entity}.CausedBy has no slot in IFC4; its value is omitted (#11037).`, { type: entity, attribute: 'CausedBy', schema: 'IFC4' }),
  );
  const dropped = [...(load || !holdsValue(args[7]) ? [] : ['AppliedLoad']), ...omitted.map((o) => o.attribute)];
  if (!load) return { body: null, losses, dropped, unusableAppliedLoad: true };
  return { body: `${target}(${[...args.slice(0, 8), args[8], args[9], args[11], '.CONST.'].join(',')})`, losses, dropped };
}
