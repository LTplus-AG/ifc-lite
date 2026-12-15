/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A document (#4594): a free-form page — text, logos, charts, BCF topics —
 * whose text is a template over the loaded model. `{IfcProject.Name}`
 * resolves when the document is shown or printed, so the same document
 * opened on the next revision of the file reads that revision's values,
 * and a binding that no longer resolves says so instead of going blank.
 *
 * The shape is plain JSON: it is what `.ifclite-document.json` carries.
 */
import { DOCUMENT_VERSION } from './document-version.js';
export { DOCUMENT_VERSION } from './document-version.js';
import { validateBlockTitle, type BlockTitle } from './block-title.js';
import { isRgbColor } from '../color-contrast';
import type { GroupOrder } from '../lists/group-sort';
import { isSavedComparison, type SavedComparison } from '../compare/savedComparisonSchema';
import { CHART_FONT_SIZE, validateChartSpec, type ChartSpec, type ReportPageSetup } from '@ifc-lite/charts';
import { isSavedListShape, type ListDefinition } from '@ifc-lite/lists';
import { isFilterGroup } from '@ifc-lite/rules';
import { migrateDocumentListBlocks } from './document-list-migration.js';
import { validateQualityGateBlock, type QualityGateBlock } from './quality-gate-types.js';
export type { QualityGateBlock } from './quality-gate-types.js';
import { validateManualReportBlock, type ManualReportBlock } from './manual-report-types.js';
import { validateIdsReportBlock, type IdsReportBlock } from './ids-report-types.js';
import { isDocumentImageDataUrl, validatePageBand, type PageBand } from './page-band.js';
import { validatePageHeading, type PageHeading } from './page-heading.js';
import { validateTextTypography, type TextFont } from './text-typography.js';
import { validateAiProvenance, validateAiReportRecord, type AiBlockProvenance, type AiReportRecord } from './ai-report-types.js';
export { TEXT_SIZE_MIN, TEXT_SIZE_MAX } from './text-typography.js';
export type { TextFont } from './text-typography.js';

export { reportBlockSourceKind } from './ids-report-types.js';
export type { IdsReportBlock, IdsReportCardinality, IdsReportCheckSummary, IdsReportRuleSummary, IdsReportVariant } from './ids-report-types.js';

/** A block that can sit two-up in a row (#4940); an unpaired half block prints full width. */
export type BlockWidth = 'full' | 'half';

export interface TextBlock extends BlockTitle {
  kind: 'text';
  id: string;
  /** Template text; `{path}` placeholders resolve against the model (see `bindings.ts`). */
  text: string;
  style: 'title' | 'heading' | 'subheading' | 'body' | 'small' | 'caption';
  /** Optional overrides of the chosen style; PDF standard fonts need no embedded asset. */
  font?: TextFont;
  fontSize?: number;
  /** Optional sRGB colours in #RRGGBB form; absent means style ink / transparent paper. */
  textColor?: string;
  backgroundColor?: string;
  width?: BlockWidth;
  /** Whole-block size, 0.5-2 (#6548): scales the block's text and graphics together; absent is 1. */
  scale?: number;
  /** Generator-written text (#6918); see `ai-report-types.ts`. */
  aiProvenance?: AiBlockProvenance;
}

export interface ImageBlock extends BlockTitle {
  kind: 'image';
  id: string;
  /** `data:image/png;base64,…` or `data:image/jpeg;base64,…` — a logo travels with the file. */
  dataUrl: string;
  /** Printed height in points; the width follows the image's aspect ratio. */
  height: number;
  align: 'left' | 'center' | 'right';
  caption?: string;
  /** `'half'` pairs this block with the next half text/chart/image into one row (#4940). Default `'full'`. */
  width?: BlockWidth;
  /** Whole-block size, 0.5-2 (#6548): scales the block's text and graphics together; absent is 1. */
  scale?: number;
}

export interface ChartBlock extends BlockTitle {
  kind: 'chart';
  id: string;
  /** A copy of the chart spec, so the document does not depend on a dashboard still existing. */
  chart: ChartSpec;
  /** Print a 3D snapshot of the chart's largest bucket next to it. */
  snapshot: boolean;
  /** Printed height in points, 120-600 (#4940). Default 220. */
  height?: number;
  /** Base chart text size, 6–24; absent preserves the renderer's default typography. */
  fontSize?: number;
  /** `'half'` pairs this block with the next half text/chart/image into one row (#4940). Default `'full'`. */
  width?: BlockWidth;
  /** Whole-block size, 0.5-2 (#6548): scales the block's text and graphics together; absent is 1. */
  scale?: number;
}

export interface TopicBlock extends BlockTitle {
  kind: 'topic';
  id: string;
  /** BCF topic GUID — survives a new IFC revision, and a re-imported BCF. */
  guid: string;
  /** Whether to print the topic's first viewpoint snapshot. */
  snapshot: boolean;
  /** Whole-block size, 0.5-2 (#6548): scales the block's text and graphics together; absent is 1. */
  scale?: number;
}

/** Blank vertical space between blocks, in points (#4940). Reuses the move/remove block UI; no other content. */
export interface SpacerBlock {
  kind: 'spacer';
  id: string;
  height: number;
}

/** Start the next content block on a fresh page (#6485); adjacent/edge breaks coalesce. */
export interface PageBreakBlock {
  kind: 'page-break';
  id: string;
}

/** Data rows a table block prints before its "… n more rows" line (#5142): one A4 portrait page by default. */
export const TABLE_ROWS_DEFAULT = 50;
export const TABLE_ROWS_MAX = 500;

/**
 * Where a table block's rows come from: a copy of a list (#5142), or the
 * store's live validation report (#5138) — the discriminator #5142 left
 * room for.
 */
export type TableSource = ListTableSource | ValidationTableSource | ComparisonTableSource;

/** Portable immutable report copy: deleting the library entry never breaks a document. */
export interface ComparisonTableSource {
  kind: 'comparison';
  comparison: SavedComparison;
}

export interface ListTableSource {
  kind: 'list';
  /**
   * A copy of the list (lists live in localStorage; the document must
   * travel), re-run on the loaded models whenever the document is shown or
   * printed. `expressIdsByModel` is never stored: it is keyed by the
   * per-load model id, so a selection snapshot is dead after any reload.
   */
  list: ListDefinition;
  /** Library / preset id the copy came from — enables "Update from saved list". */
  fromListId?: string;
}

/** Which rows a validation-results table prints (#5138). `'sets'` lists one row per `SetResult` (uniqueness/aggregate check) instead of per entity. */
export type ValidationRowsMode = 'failed' | 'passed' | 'all' | 'sets';

/** Every column a validation-results table can show; `resolve-validation-table.ts` picks values by these ids. */
export type TableColumnId =
  | 'rule' | 'result' | 'entityType' | 'name' | 'globalId' | 'model'
  | 'actual' | 'expected' | 'reason' | 'set' | 'members';

export const TABLE_COLUMN_IDS: readonly TableColumnId[] = [
  'rule', 'result', 'entityType', 'name', 'globalId', 'model', 'actual', 'expected', 'reason', 'set', 'members',
];

/**
 * A table block fed by the store's validation report (#5138), resolved at
 * render/print time — never a snapshot copied into the document — so a
 * document opened after re-validating shows THAT run's rows, and one whose
 * report is stale or absent says so instead of printing yesterday's rows.
 */
export interface ValidationTableSource {
  kind: 'validation';
  /** Narrows to one specification/rule; every rule when absent. */
  ruleId?: string;
  rows: ValidationRowsMode;
  columns: TableColumnId[];
}

/** A paginated table (#5142, #5138), with its head repeated on each page.
 * Version 4 introduced validation sources; the version bump makes older
 * readers report "newer version" instead of misdiagnosing the block as a
 * broken list (review finding, #5138). */
export interface TableBlock extends BlockTitle {
  kind: 'table';
  id: string;
  source: TableSource;
  /** Printed above the table; empty → the list's name (list source) or "Validation results" (validation source). */
  title?: string;
  caption?: string;
  /** Data rows printed before "… n more rows"; 1..TABLE_ROWS_MAX, default TABLE_ROWS_DEFAULT. */
  maxRows?: number;
  /** Group ordering at every nesting level; absent retains count-descending defaults. */
  groupOrder?: GroupOrder;
  /** Optional opaque table-header background; absent uses the default slate. */
  headerBackground?: string;
  /** Optional opaque header ink; absent chooses black or white for contrast. */
  headerTextColor?: string;
  /** Whole-block size, 0.5-2 (#6548): scales the block's text and graphics together; absent is 1. */
  scale?: number;
}

export type DocumentBlock = TextBlock | ImageBlock | ChartBlock | TopicBlock | SpacerBlock | PageBreakBlock | TableBlock | IdsReportBlock | ManualReportBlock | QualityGateBlock;
export type DocumentBlockKind = DocumentBlock['kind'];

export const CHART_BLOCK_HEIGHT_MIN = 120;
export const CHART_BLOCK_HEIGHT_MAX = 600;
export const CHART_BLOCK_HEIGHT_DEFAULT = 220;

/** Whole-block size bounds (#6548): below 0.5 printed text is unreadable, above 2 a block cannot share a page with anything. */
export const BLOCK_SCALE_MIN = 0.5;
export const BLOCK_SCALE_MAX = 2;

/** The factor a block is laid out at: absent, non-finite or out-of-range reads as 1, like `chartFontScale`. */
export function blockScale(block: { kind: string; scale?: number }): number {
  // A spacer is blank space with its own height, and a page break has no content: neither scales.
  const scale = block.kind === 'spacer' || block.kind === 'page-break' ? undefined : block.scale;
  return typeof scale === 'number' && Number.isFinite(scale) && scale >= BLOCK_SCALE_MIN && scale <= BLOCK_SCALE_MAX ? scale : 1;
}

export interface DocumentSpec {
  version: typeof DOCUMENT_VERSION;
  id: string;
  name: string;
  page: ReportPageSetup;
  /** Independent printed heading; absence retains the library name and default style. */
  pageHeading?: PageHeading;
  /** Optional repeated footer; absence keeps the generated receipt and counter. */
  pageFooter?: PageBand;
  blocks: DocumentBlock[];
  /** Embedded evidence and claims of an AI-drafted report (#6918). */
  aiReport?: AiReportRecord;
}

/** Shared pairing rule for saved, resolved, and preview blocks. */
export function isHalfPairable<T extends { kind: string }>(block: T): block is T & { kind: 'text' | 'chart' | 'image'; width: 'half' } {
  return (block.kind === 'text' || block.kind === 'chart' || block.kind === 'image') && 'width' in block && block.width === 'half';
}

/**
 * `.ifclite-document.json` version 1 -> 2 (#4940) -> 3 (#5142) -> 4 (#5138) -> 5 (#5125) -> 6 (#4940 follow ups) -> 7 (#6401) -> 8 (#6485) -> 9 (#6506) -> 10 (#6507) -> 11 (#6548) -> 12 (#6610) -> 13 (#7186) -> 14 (#10458):
 * every step is additive (v2: chart/image `width`/`height`, text styles, spacer; v3: table
 * over a list; v4: its validation source; v5: IDS report block; v6: text font, size and
 * half-width layout; v7: manual-validation report block; v8: explicit page-break block; v9: saved comparison tables; v10: live manual checklist
 * identity and optional compact/benchmark presentation; v11: optional whole-block `scale`; v13: captured embedded List populations;
 * v14: linked quality gate blocks). The report block's optional
 * `sourceKind` (#6372) is additive within v6: an absent value reads as `'ids'`, the label
 * every earlier block printed. An older file only has its version raised. Embedded v1 Lists
 * conditions are also normalized into Rules groups (#5894), including in a document already
 * at the current version. The bump makes an older viewer refuse a block it cannot print
 * instead of misreporting it as broken (see `TableBlock`). Anything that is not a
 * recognizable older document passes through unchanged so `validateDocumentSpec` reports
 * the real problem.
 */
export function migrateDocumentSpec(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const version = raw.version === 1 || raw.version === 2 || raw.version === 3 || raw.version === 4 || raw.version === 5 || raw.version === 6 || raw.version === 7 || raw.version === 8 || raw.version === 9 || raw.version === 10 || raw.version === 11 || raw.version === 12 || raw.version === 13
    ? DOCUMENT_VERSION : raw.version;
  return { ...raw, version, blocks: migrateDocumentListBlocks(raw.blocks) };
}

export type DocumentValidationError = import('@ifc-lite/sdk/review').PortableReportValidationError;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === 'string';

/** Structural validation of a parsed document; every problem, with its JSON path. */
export function validateDocumentSpec(input: unknown): DocumentValidationError[] {
  const errors: DocumentValidationError[] = [];
  if (!isRecord(input)) return [{ path: '', message: 'expected an object' }];
  if (input.version !== DOCUMENT_VERSION) {
    // A version above what this viewer knows is a distinct, more useful message than the generic
    // mismatch: the file is not broken, this viewer is just older than it (review finding, #5138).
    errors.push(typeof input.version === 'number' && input.version > DOCUMENT_VERSION
      ? { path: 'version', message: `saved by a newer version of ifc-lite (document version ${input.version}); this viewer knows up to version ${DOCUMENT_VERSION}` }
      : { path: 'version', message: `expected version ${DOCUMENT_VERSION}` });
  }
  if (!isString(input.id) || input.id.length === 0) errors.push({ path: 'id', message: 'expected a non-empty string' });
  if (!isString(input.name)) errors.push({ path: 'name', message: 'expected a string' });
  if (input.pageHeading !== undefined) errors.push(...validatePageHeading(input.pageHeading));
  if (input.pageFooter !== undefined) errors.push(...validatePageBand(input.pageFooter, 'pageFooter'));
  if (input.aiReport !== undefined) validateAiReportRecord(input.aiReport, errors);
  const page = input.page;
  if (!isRecord(page) || (page.size !== 'A4' && page.size !== 'A3') || (page.orientation !== 'portrait' && page.orientation !== 'landscape')) {
    errors.push({ path: 'page', message: 'expected { size: A4 | A3, orientation: portrait | landscape }' });
  }
  if (!Array.isArray(input.blocks)) {
    errors.push({ path: 'blocks', message: 'expected an array' });
    return errors;
  }
  const ids = new Set<string>();
  const TEXT_STYLE_NAMES = ['title', 'heading', 'subheading', 'body', 'small', 'caption'];
  const checkWidth = (block: Record<string, unknown>, at: string): void => {
    if (block.width !== undefined && block.width !== 'full' && block.width !== 'half') errors.push({ path: `${at}.width`, message: 'expected full | half' });
  };
  input.blocks.forEach((block: unknown, i) => {
    const at = `blocks[${i}]`;
    if (!isRecord(block)) {
      errors.push({ path: at, message: 'expected an object' });
      return;
    }
    if (!isString(block.id) || block.id.length === 0) errors.push({ path: `${at}.id`, message: 'expected a non-empty string' });
    else if (ids.has(block.id)) errors.push({ path: `${at}.id`, message: `duplicate block id "${block.id}"` });
    else ids.add(block.id);
    if (block.kind !== 'ids-report' && block.kind !== 'manual-report' && block.kind !== 'spacer' && block.kind !== 'page-break') validateBlockTitle(block, at, errors);
    if (block.kind !== 'spacer' && block.kind !== 'page-break' && block.scale !== undefined
      && (typeof block.scale !== 'number' || !Number.isFinite(block.scale) || block.scale < BLOCK_SCALE_MIN || block.scale > BLOCK_SCALE_MAX)) {
      errors.push({ path: `${at}.scale`, message: `expected a number between ${BLOCK_SCALE_MIN} and ${BLOCK_SCALE_MAX}` });
    }
    switch (block.kind) {
      case 'text':
        if (!isString(block.text)) errors.push({ path: `${at}.text`, message: 'expected a string' });
        if (!TEXT_STYLE_NAMES.includes(block.style as string)) errors.push({ path: `${at}.style`, message: `expected ${TEXT_STYLE_NAMES.join(' | ')}` });
        errors.push(...validateTextTypography(block, at));
        if (block.aiProvenance !== undefined) validateAiProvenance(block.aiProvenance, at, errors);
        if (block.backgroundColor !== undefined && !isRgbColor(block.backgroundColor)) errors.push({ path: `${at}.backgroundColor`, message: 'expected an RGB colour in #RRGGBB form' });
        checkWidth(block, at);
        break;
      case 'image':
        if (!isDocumentImageDataUrl(block.dataUrl)) errors.push({ path: `${at}.dataUrl`, message: 'expected a PNG or JPEG data URL' });
        if (typeof block.height !== 'number' || !Number.isFinite(block.height) || !(block.height > 0)) errors.push({ path: `${at}.height`, message: 'expected a positive number' });
        if (block.align !== 'left' && block.align !== 'center' && block.align !== 'right') errors.push({ path: `${at}.align`, message: 'expected left | center | right' });
        if (block.caption !== undefined && !isString(block.caption)) errors.push({ path: `${at}.caption`, message: 'expected a string' });
        checkWidth(block, at);
        break;
      case 'chart':
        for (const error of validateChartSpec(block.chart)) errors.push({ path: `${at}.chart${error.path}`, message: error.message });
        if (typeof block.snapshot !== 'boolean') errors.push({ path: `${at}.snapshot`, message: 'expected a boolean' });
        if (block.fontSize !== undefined && (typeof block.fontSize !== 'number' || !Number.isFinite(block.fontSize) || block.fontSize < CHART_FONT_SIZE.min || block.fontSize > CHART_FONT_SIZE.max)) {
          errors.push({ path: `${at}.fontSize`, message: `expected a number between ${CHART_FONT_SIZE.min} and ${CHART_FONT_SIZE.max}` });
        }
        if (block.height !== undefined && (typeof block.height !== 'number' || !Number.isFinite(block.height) || block.height < CHART_BLOCK_HEIGHT_MIN || block.height > CHART_BLOCK_HEIGHT_MAX)) {
          errors.push({ path: `${at}.height`, message: `expected a number between ${CHART_BLOCK_HEIGHT_MIN} and ${CHART_BLOCK_HEIGHT_MAX}` });
        }
        checkWidth(block, at);
        break;
      case 'topic':
        if (!isString(block.guid) || block.guid.length === 0) errors.push({ path: `${at}.guid`, message: 'expected a topic GUID' });
        if (typeof block.snapshot !== 'boolean') errors.push({ path: `${at}.snapshot`, message: 'expected a boolean' });
        break;
      case 'spacer':
        // Number.isFinite also rejects Infinity/-Infinity/NaN — a `1e309` in an imported file
        // parses as Infinity and would otherwise pass "a positive number" straight into a CSS
        // height in the preview (review finding).
        if (typeof block.height !== 'number' || !Number.isFinite(block.height) || !(block.height > 0)) errors.push({ path: `${at}.height`, message: 'expected a positive number' });
        break;
      case 'page-break': break;
      case 'table':
        validateTableBlock(block, at, errors);
        break;
      case 'ids-report':
        validateIdsReportBlock(block, at, errors);
        break;
      case 'manual-report': validateManualReportBlock(block, at, errors); break;
      case 'quality-gate': validateQualityGateBlock(block, at, errors); break;
      default:
        errors.push({ path: `${at}.kind`, message: 'expected text | image | chart | topic | spacer | page-break | table | ids-report | manual-report | quality-gate' });
    }
  });
  return errors;
}

const VALIDATION_ROWS_MODES = ['failed', 'passed', 'all', 'sets'];

/** Structural check of a table block (#5142, #5138); the list engine / validation report reading validates the definition's meaning at run time. */
function validateTableBlock(block: Record<string, unknown>, at: string, errors: DocumentValidationError[]): void {
  const source = block.source;
  if (!isRecord(source) || (source.kind !== 'list' && source.kind !== 'validation' && source.kind !== 'comparison')) {
    errors.push({ path: `${at}.source`, message: 'expected source.kind list | validation | comparison' });
  } else if (source.kind === 'list') {
    const list = source.list;
    if (!isSavedListShape(list) || !Array.isArray(list.groups) || !list.groups.every(isFilterGroup)) {
      errors.push({ path: `${at}.source.list`, message: 'expected a list definition' });
    } else if (list.expressIdsByModel !== undefined) {
      errors.push({ path: `${at}.source.list.expressIdsByModel`, message: 'not allowed in a document' });
    } else if (Array.isArray(list.columns) && new Set(list.columns.map((column: unknown) => (isRecord(column) ? column.id : column))).size !== list.columns.length) {
      // So a stored document migrates its list, which renames the repeat (#13776).
      errors.push({ path: `${at}.source.list.columns`, message: 'repeats a column id' });
    }
    if (source.fromListId !== undefined && !isString(source.fromListId)) errors.push({ path: `${at}.source.fromListId`, message: 'expected a string' });
  } else if (source.kind === 'comparison') {
    if (!isSavedComparison(source.comparison)) errors.push({ path: `${at}.source.comparison`, message: 'expected a saved comparison report' });
  } else {
    if (source.ruleId !== undefined && !isString(source.ruleId)) errors.push({ path: `${at}.source.ruleId`, message: 'expected a string' });
    if (!VALIDATION_ROWS_MODES.includes(source.rows as string)) errors.push({ path: `${at}.source.rows`, message: `expected ${VALIDATION_ROWS_MODES.join(' | ')}` });
    if (!Array.isArray(source.columns) || source.columns.length === 0 || !source.columns.every((c: unknown) => TABLE_COLUMN_IDS.includes(c as TableColumnId))) {
      errors.push({ path: `${at}.source.columns`, message: `expected a non-empty array of ${TABLE_COLUMN_IDS.join(' | ')}` });
    }
  }
  if (block.caption !== undefined && !isString(block.caption)) errors.push({ path: `${at}.caption`, message: 'expected a string' });
  if (block.groupOrder !== undefined && block.groupOrder !== 'count' && block.groupOrder !== 'label') errors.push({ path: `${at}.groupOrder`, message: 'expected count | label' });
  if (block.headerBackground !== undefined && !isRgbColor(block.headerBackground)) errors.push({ path: `${at}.headerBackground`, message: 'expected an RGB colour in #RRGGBB form' });
  if (block.headerTextColor !== undefined && !isRgbColor(block.headerTextColor)) errors.push({ path: `${at}.headerTextColor`, message: 'expected an RGB colour in #RRGGBB form' });
  if (block.maxRows !== undefined && (!Number.isInteger(block.maxRows) || (block.maxRows as number) < 1 || (block.maxRows as number) > TABLE_ROWS_MAX)) {
    errors.push({ path: `${at}.maxRows`, message: `expected an integer between 1 and ${TABLE_ROWS_MAX}` });
  }
}

/** The copy of a list a table block stores: a fresh id, no selection snapshot (see `ListTableSource.list`). */
export function listCopyForDocument(list: ListDefinition, id: string): ListDefinition {
  const { expressIdsByModel: _dropped, ...rest } = list;
  void _dropped;
  return { ...rest, id };
}
