/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Validation tools (spec §7.4): IDS and audit.
 *
 * IDS validation pulls in the buildingSMART rule engine via @ifc-lite/ids.
 * model_audit produces a Lighthouse-style health score per category.
 */

import { auditIDSStructure, parseIDS, validateIDS, createTranslationService, type IDSValidationReport, type SupportedLocale } from '@ifc-lite/ids';
import { IFC_ENTITY_NAMES, iterateEffectiveEntities } from '@ifc-lite/data';
import { assertParsedEntities, getInheritanceChainAcrossSchemas, getModelNotEvaluated, IfcInputError } from '@ifc-lite/parser';
import { foldedTypeCounts, pendingMutationsField, pendingOverlay, stepText, effectiveSourceIds, pendingEntityMembership, isProductType } from '@ifc-lite/sdk/headless';
import { EntityNode } from '@ifc-lite/query';
import type { Tool } from './types.js';
import { fmtInt, okResult, resolveModel } from './util.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { withSafeReads, type ReadText } from '../safe-read.js';
import type { ToolContext } from '../context.js';
import { buildIdsAccessor } from './ids-accessor.js';
import { nativeReviewModel, retainedReport, reviewCaptures, reviewAccess } from './review-captures.js';
import { buildDropCensusIssues, dropCensusJson } from './drop-census-issues.js';
import { READ_ONLY } from './annotations.js';

export const idsValidate = {
  name: 'ids_validate', title: 'Validate against IDS', annotations: READ_ONLY,
  description: 'Run an IDS rule set against the model. Either pass `ids_xml` inline or `ids_path` to read from disk.',
  scope: 'validate',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      ids_xml: { type: 'string', description: 'Inline IDS XML content.' },
      ids_path: { type: 'string', description: 'Path to .ids file (subject to allowedPaths).' },
      locale: { type: 'string', enum: ['en', 'de', 'fr'], default: 'en' },
    },
    additionalProperties: false,
  },
  handler: withSafeReads(async (input: Record<string, unknown>, ctx: ToolContext, read) => {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const xml = await loadIdsXml(input, read.text);

    const idsDoc = parseIDS(xml);
    // `m.backend.getMutationView()` is null until the first `bim.mutate.*`
    // call (built lazily, #4857's pattern); `buildIdsAccessor` passes
    // `undefined` on to `createDataAccessor` for that same-shape null, which
    // is the byte-identical no-visibility-view path (#5184).
    const accessor = buildIdsAccessor(m.store, m.backend.getMutationView() ?? undefined);
    const locale = (input.locale as SupportedLocale | undefined) ?? 'en';
    const captures = reviewCaptures(ctx);
    const capture = await captures.begin('ids', xml, [nativeReviewModel(m)], reviewAccess(ctx, 'validate').models, reviewAccess(ctx, 'validate').allowed, ctx.signal);
    try {
      if (ctx.signal.aborted) throw new DOMException('Validation aborted', 'AbortError');
      const report = await validateIDS(
        idsDoc,
        accessor,
        { modelId: m.id, schemaVersion: m.store.schemaVersion, entityCount: m.store.entityCount },
        {
          translator: createTranslationService(locale),
          onProgress: (p) => {
            if (ctx.signal.aborted) throw new DOMException('Validation aborted', 'AbortError');
            ctx.progress.report(p.percentage / 100, `Validating ${p.phase} (${p.specificationIndex + 1}/${p.totalSpecifications})`, 100);
          },
        },
      );

      if (ctx.signal.aborted) throw new DOMException('Validation aborted', 'AbortError');
      const audit = await auditIDSStructure(idsDoc, { xsdValidation: false, coherenceChecks: false });
      const warnings = audit.issues.filter(issue =>
        issue.code === 'E_IFC_ENTITY_UNKNOWN' || issue.code === 'E_IFC_PROP_NOT_IN_PSET' || issue.code === 'W_IFC_PSET_RESERVED_PREFIX'
      ).map(issue => issue.message);
      if (ctx.signal.aborted) throw new DOMException('Validation aborted', 'AbortError');
      read.keep(retainedReport(ctx, capture, report));
      const summary = summarizeIdsReport(report);
      return okResult(
        [`IDS: ${summary.passedSpecifications}/${summary.totalSpecifications} specs passed, ${summary.notEvaluatedSpecifications} not evaluated.`,
          ...warnings.map(message => `Warning: ${message}`)].join('\n'),
        { summary, report, ...(warnings.length > 0 && { warnings }) },
      );
    } catch (error) {
      captures.abandon(capture, ctx.signal.aborted ? 'aborted' : 'producer-failed');
      if (error instanceof IfcInputError) {
        throw new ToolExecutionError({ code: ToolErrorCode.PARSE_FAILED, message: error.message });
      }
      throw error;
    }
  }),
} satisfies Tool;

/**
 * Resolve IDS source from `ids_xml` (inline) or `ids_path` (disk),
 * enforcing the optional `allowedPaths` allowlist on disk reads. Shared by
 * `ids_validate` and `ids_explain` so both tools apply identical guards;
 * the previous arrangement let `ids_explain` read arbitrary paths in
 * restricted stdio deployments.
 */
export async function loadIdsXml(
  input: Record<string, unknown>,
  readText: ReadText,
): Promise<string> {
  if (typeof input.ids_xml === 'string') return input.ids_xml;
  if (typeof input.ids_path === 'string') return readText(input.ids_path);
  throw new ToolExecutionError({
    code: ToolErrorCode.INVALID_INPUT,
    message: 'Provide ids_xml or ids_path.',
  });
}

/**
 * Project the validator's own `report.summary` into the shape this tool
 * has always returned, instead of re-deriving pass/fail counts from
 * `specificationResults`.
 *
 * A prior version recomputed everything from `entityResults`, treated
 * `report` as an `unknown` cast to a hand-written minimal interface, and
 * used `entityResults.length > 0` as the pass condition for a
 * specification — so a specification that legitimately passes while
 * matching zero entities (`minOccurs="0"`, or a prohibited spec that
 * correctly matches nothing) was reported as failed. Because the report
 * is typed as the real `IDSValidationReport` here, `report.summary` is
 * the only field this function can read for these numbers — there is no
 * `entityResults` shape left to drift back onto.
 */
function summarizeIdsReport(report: IDSValidationReport): {
  totalSpecifications: number;
  passedSpecifications: number;
  failedSpecifications: number;
  notEvaluatedSpecifications: number;
  notApplicableSpecifications: number;
  totalEntities: number;
  passedEntities: number;
  failedEntities: number;
  overallPassRate: number;
} {
  const s = report.summary;
  return {
    totalSpecifications: s.totalSpecifications,
    passedSpecifications: s.passedSpecifications,
    failedSpecifications: s.failedSpecifications,
    notEvaluatedSpecifications: s.notEvaluatedSpecifications ?? 0,
    notApplicableSpecifications: s.totalSpecifications - s.passedSpecifications - s.failedSpecifications,
    totalEntities: s.totalEntitiesChecked,
    passedEntities: s.totalEntitiesPassed,
    failedEntities: s.totalEntitiesFailed,
    overallPassRate: s.overallPassRate,
  };
}

const idsExplain: Tool = {
  name: 'ids_explain', title: 'Explain IDS specification', annotations: READ_ONLY,
  description: 'Produce a natural-language explanation of a single IDS specification (applicability + requirements).',
  scope: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      ids_xml: { type: 'string' },
      ids_path: { type: 'string' },
      spec_name: { type: 'string', description: 'Name of the specification to explain.' },
    },
    additionalProperties: false,
  },
  handler: withSafeReads(async (input: Record<string, unknown>, ctx: ToolContext, read) => {
    const xml = await loadIdsXml(input, read.text);

    const doc = parseIDS(xml) as { specifications?: Array<{ name?: string; applicability?: unknown; requirements?: unknown[] }> };
    const target = input.spec_name as string | undefined;
    const specs = target ? (doc.specifications ?? []).filter((s) => s.name === target) : (doc.specifications ?? []);
    if (specs.length === 0) {
      throw new ToolExecutionError({
        code: ToolErrorCode.INVALID_INPUT,
        message: `Specification '${target}' not found in IDS document.`,
      });
    }
    const explanations = specs.map((s) => ({
      name: s.name,
      applicability: s.applicability,
      requirements: s.requirements,
    }));
    ctx.log.log('debug', 'ids_explain', { count: explanations.length });
    return okResult(`Loaded ${explanations.length} specification(s).`, { specifications: explanations });
  }),
};

const modelAudit: Tool = {
  name: 'model_audit', title: 'Model health audit', annotations: READ_ONLY,
  description: 'Comprehensive model health check: required entities, GlobalId uniqueness, orphan detection, naming conventions, broken relationships. Returns Lighthouse-style scores per category.',
  scope: 'validate',
  inputSchema: {
    type: 'object',
    properties: { model_id: { type: 'string' } },
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    try {
      assertParsedEntities(m.store, 'check');
    } catch (error) {
      if (error instanceof IfcInputError) {
        throw new ToolExecutionError({ code: ToolErrorCode.PARSE_FAILED, message: error.message });
      }
      throw error;
    }
    const notEvaluated = getModelNotEvaluated(m.store);
    const issues: Array<{ severity: 'error' | 'warning' | 'info'; category: string; rule: string; message: string; entityCount?: number }> = [];
    // The audit answers about the session, not about the file as parsed (#2014).
    // It is the tool an agent is most likely to trust, so scoring a model clean
    // on identity while a queued `entity_create` has just duplicated a GlobalId
    // is the same defect this rule's #2003 fix was about: a pass that was never
    // earned. Counts come from the folded type table for the same reason.
    const overlay = pendingOverlay(m);
    const typeCounts = foldedTypeCounts(m.store, overlay);

    // 1. Required spatial entities
    for (const t of ['IFCPROJECT', 'IFCSITE', 'IFCBUILDING']) {
      const count = typeCounts.get(t) ?? 0;
      // STEP type names are stored UPPERCASE; a message an agent reads renders
      // them in IfcPascalCase. `Missing required entity IFCSITE` sat next to
      // `No IfcBuildingStorey entities` in the same payload.
      const name = IFC_ENTITY_NAMES[t] ?? t;
      if (count === 0) {
        issues.push({ severity: 'error', category: 'structure', rule: 'required-entity', message: `Missing required entity ${name}` });
      } else if (t === 'IFCPROJECT' && count > 1) {
        issues.push({ severity: 'error', category: 'structure', rule: 'single-project', message: `Multiple ${name} entities (${count})` });
      }
    }
    if ((typeCounts.get('IFCBUILDINGSTOREY') ?? 0) === 0) {
      issues.push({ severity: 'warning', category: 'structure', rule: 'has-storeys', message: 'No IfcBuildingStorey entities' });
    }

    // 2. GlobalId uniqueness (only IfcRoot subtypes)
    //
    // Cross-schema, not the parser's IFC4_ADD2_TC1 codegen pin (#2003): the pin
    // answers an empty chain for 39 IFC2X3 `IfcRoot` classes, 80 IFC4X3 ones and
    // 4 post-ADD2 IFC4 ones, and this rule skipped every one of them — so
    // `model_audit` scored a file clean on identity without having looked at it.
    // The test is `includes`, which is what makes the swap safe: the two
    // functions return opposite orders, so any positional read of the chain
    // would invert on 717 of the 776 pinned classes. Over those 776 the verdicts
    // and leaf names are identical, so no IFC4 file changes — measured in
    // `packages/parser/test/inheritance-chain-equivalence.test.ts`.
    const seen = new Map<string, number[]>();
    const addGid = (gid: string, id: number): void => {
      if (!gid) return;
      const list = seen.get(gid) ?? [];
      list.push(id);
      seen.set(gid, list);
    };
    // 3. Naming
    let unnamed = 0;
    let totalProducts = 0;
    const countName = (name: string): void => {
      totalProducts++;
      if (!name || name.trim() === '') unnamed++;
    };
    // `isProductType`, not "anything that is not a relationship or a property".
    // The old test let `IfcCartesianPoint`, `IfcLocalPlacement` and every other
    // geometry primitive into the denominator — none of which carries a Name, so
    // they all counted as unnamed and `dataQuality` scored the file on how much
    // geometry it had rather than on how well its products were named. This is
    // the same rule an untyped `query_entities` uses for "a product".
    const edits = overlay?.attributesByEntity();
    const classFlags = new Map<string, { root: boolean; product: boolean }>();
    for (const { expressId, type, overlayCreated } of iterateEffectiveEntities(
      m.store, pendingEntityMembership(overlay), undefined, effectiveSourceIds(m.store),
    )) {
      let flags = classFlags.get(type);
      if (!flags) {
        flags = { root: getInheritanceChainAcrossSchemas(type).includes('IfcRoot'), product: isProductType(type) };
        classFlags.set(type, flags);
      }
      if (!flags.root && !flags.product) continue;

      const created = overlayCreated ? overlay?.createdEntity(expressId) : null;
      const edited = overlayCreated ? undefined : edits?.get(expressId);
      const positional = overlayCreated ? undefined : overlay?.positionalAttributes(expressId);
      let node: EntityNode | undefined;
      const sourceNode = (): EntityNode => node ??= new EntityNode(m.store, expressId);

      if (flags.root) {
        const globalId = created ? created.globalId
          : edited?.has('GlobalId') ? edited.get('GlobalId') ?? ''
          : positional?.has(0) ? stepText(positional.get(0)) ?? ''
          : sourceNode().globalId;
        addGid(globalId, expressId);
      }
      if (flags.product) {
        const name = created ? created.name ?? ''
          : edited?.has('Name') ? edited.get('Name') ?? ''
          : positional?.has(2) ? stepText(positional.get(2)) ?? ''
          : sourceNode().name;
        countName(name);
      }
    }
    let duplicates = 0;
    for (const [gid, ids] of seen) {
      if (ids.length > 1) {
        duplicates++;
        issues.push({ severity: 'error', category: 'identity', rule: 'duplicate-globalid', message: `Duplicate GlobalId ${gid} on ${ids.length} entities` });
      }
    }
    if (unnamed > 0) {
      issues.push({
        severity: 'warning', category: 'data-quality', rule: 'has-name', entityCount: unnamed,
        message: `${fmtInt(unnamed)} of ${fmtInt(totalProducts)} entities have no Name attribute.`,
      });
    }

    // 4. Semantic drop census (#4208): classes the loader silently skipped.
    // dropCensus is only absent for a store built by a path that doesn't
    // compute one (e.g. a cache-restored store) — surface that explicitly
    // rather than rendering it the same as "nothing was dropped". Issue
    // construction lives in drop-census-issues.ts (module-size split).
    const dropCensus = m.store.dropCensus;
    issues.push(...buildDropCensusIssues(dropCensus));

    // Lighthouse-style category scores: % of entities that pass each category check.
    const scores = {
      structure: scoreFromIssues(issues, 'structure'),
      identity: 100 - clamp(duplicates * 10),
      dataQuality: totalProducts === 0 ? 100 : Math.round(((totalProducts - unnamed) / totalProducts) * 100),
    };
    const overall = Math.round((scores.structure + scores.identity + scores.dataQuality) / 3);
    const incompleteNote = notEvaluated.length > 0
      ? ` Could not be checked completely: ${notEvaluated.map((e) => e.reason).join(' ')}`
      : '';
    return okResult(
      `Audit score: ${overall}/100 (${issues.length} issue${issues.length === 1 ? '' : 's'}).${incompleteNote}`,
      {
        overall,
        scores,
        issues,
        totals: { products: totalProducts, unnamed, duplicateGlobalIds: duplicates },
        dropCensus: dropCensusJson(dropCensus),
        ...(notEvaluated.length > 0 ? { notEvaluated } : {}),
        ...pendingMutationsField(overlay),
      },
    );
  },
};

function scoreFromIssues(issues: Array<{ severity: string; category: string }>, cat: string): number {
  const errs = issues.filter((i) => i.category === cat && i.severity === 'error').length;
  const warns = issues.filter((i) => i.category === cat && i.severity === 'warning').length;
  return clamp(100 - errs * 25 - warns * 10);
}

function clamp(v: number): number {
  return Math.max(0, Math.min(100, v));
}

export const validationTools: Tool[] = [idsValidate, idsExplain, modelAudit];
