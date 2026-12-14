/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The parts of an `.xlsx` that exceljs reads, written again with only what the requirement table needs and
 * counted over the whole workbook as they are read. exceljs keeps one object per element it reads and sizes
 * arrays by the numbers it reads, so every element kept has a limit and every number a bound.
 */

/** Bytes the zip may inflate to, summed over its entries, and bytes the parts may be rebuilt to. */
export const MAX_XLSX_INFLATED = 32 * 1024 * 1024;
/** Parts the zip may hold, and how many of any element without its own limit the workbook may hold. */
export const MAX_XLSX_ENTRIES = 1000;
/** Cells the table may hold, counting the blanks before each row's last cell. */
export const MAX_XLSX_CELLS = 250_000;
/** Cells merged ranges cover, which exceljs fills on load with several objects each. */
export const MAX_XLSX_MERGED_CELLS = 200_000;
/** Merged ranges over all sheets: exceljs checks each against every earlier one, so 20,000 take 20 s. */
const MAX_XLSX_MERGES = 2000;
/** Number formats and cell formats a workbook may hold: Excel's own limit on cell formats since Excel 2010. */
export const MAX_XLSX_FORMATS = 65_490;
/**
 * Elements the parts may hold in all, each merged cell counted as one: exceljs keeps several objects for each
 * row, cell or merged cell it reads, so the limits above must not stack.
 */
const MAX_XLSX_ELEMENTS = 400_000;
/** The limit of an element bounded only by `MAX_XLSX_ELEMENTS`, which its own count never passes first. */
const BY_TOTAL = MAX_XLSX_ELEMENTS;
/** Attributes one element may give, counted as they are parsed: the root keeps all its namespace declarations. */
const MAX_XLSX_ATTRIBUTES = 100;
/** Excel's rows per sheet. */
const EXCEL_ROWS = 1_048_576;

/** A workbook exceljs cannot load, with the reason exceljs gives when it words one itself. */
export const unreadable = (cause?: unknown, why?: string): Error => new Error(`the xlsx file is not a workbook it can read${why ? `: ${why}` : ''}`, { cause });
export const tooBig = (): Error => new Error(`the xlsx file unpacks to more than ${MAX_XLSX_INFLATED / (1024 * 1024)} MB`);

export function joined(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let n = 0;
  for (const c of chunks) {
    out.set(c, n);
    n += c.length;
  }
  return out;
}

/**
 * An element kept: the elements kept under it by local name, the attributes it keeps by the exact name exceljs
 * reads, whether it keeps its text, and how many of it the workbook may hold over all its parts (by default
 * `MAX_XLSX_ENTRIES`), and what to call them when there are too many.
 */
interface Kept { kids?: string[]; attrs?: string[]; text?: boolean; max?: number; what?: string }

/**
 * What exceljs reads that the table needs, from the root down. exceljs expands every other range it reads
 * (columns, validations, defined names, hyperlinks), and keeps one object per format, font or string, so nothing
 * else reaches it and those are counted.
 */
const TREES: Record<'worksheet' | 'workbook' | 'styleSheet' | 'sst' | 'Relationships', Record<string, Kept>> = {
  worksheet: {
    worksheet: { kids: ['sheetData', 'mergeCells'] },
    sheetData: { kids: ['row'] },
    row: { kids: ['c'], attrs: ['r'], max: BY_TOTAL },
    c: { kids: ['f', 'v', 'is'], attrs: ['r', 's', 't'], max: MAX_XLSX_CELLS },
    f: { attrs: ['t', 'ref', 'si'], text: true, max: BY_TOTAL },
    v: { text: true, max: BY_TOTAL },
    is: { kids: ['t', 'r'], max: BY_TOTAL },
    r: { kids: ['t'], max: BY_TOTAL },
    t: { attrs: ['xml:space'], text: true, max: BY_TOTAL },
    mergeCells: { kids: ['mergeCell'] },
    mergeCell: { attrs: ['ref'], max: MAX_XLSX_MERGES, what: 'merged ranges' },
  },
  workbook: {
    workbook: { kids: ['workbookPr', 'sheets'] },
    workbookPr: { attrs: ['date1904'] },
    sheets: { kids: ['sheet'] },
    // Only the sheet the table reads is kept (`rebuiltParts`): each exceljs loads may cost 16,384 columns.
    sheet: { attrs: ['name', 'sheetId', 'state', 'r:id'] },
  },
  // A cell's number format is all the table reads of its style: whether it is a date.
  styleSheet: {
    styleSheet: { kids: ['numFmts', 'cellXfs'] },
    numFmts: { kids: ['numFmt'] },
    numFmt: { attrs: ['numFmtId', 'formatCode'], max: MAX_XLSX_FORMATS },
    cellXfs: { kids: ['xf'] },
    xf: { attrs: ['numFmtId'], max: MAX_XLSX_FORMATS },
  },
  sst: {
    sst: { kids: ['si'] },
    si: { kids: ['t', 'r'], max: BY_TOTAL },
    r: { kids: ['t'], max: BY_TOTAL },
    t: { attrs: ['xml:space'], text: true, max: BY_TOTAL },
  },
  // More relationships than the zip may hold parts would name parts it does not hold.
  Relationships: {
    Relationships: { kids: ['Relationship'] },
    Relationship: { attrs: ['Id', 'Type', 'Target', 'TargetMode'] },
  },
};
type PartKind = keyof typeof TREES;

const WORKSHEET = /^xl\/worksheets\/sheet\d+\.xml$/;
/** The worksheet part names exceljs reads, which take in more than `WORKSHEET` does. */
const EXCELJS_WORKSHEET = /xl\/worksheets\/sheet\d+[.]xml/;
/**
 * The parts other than the worksheet the table needs, and the tree each is rebuilt from, in the order rebuilt: the
 * workbook's relationships come before the workbook, whose sheets are chosen by them.
 */
const PARTS = {
  'xl/_rels/workbook.xml.rels': 'Relationships',
  'xl/workbook.xml': 'workbook',
  '_rels/.rels': 'Relationships',
  'xl/styles.xml': 'styleSheet',
  'xl/sharedStrings.xml': 'sst',
} as const satisfies Record<string, PartKind>;
const NEEDED = new Set<string>(Object.keys(PARTS));
/**
 * Whether the table may need a part exceljs reads: no drawing, table, comment, theme or document property, and of
 * the worksheets (`xl/worksheets/sheetN.xml`) only the one the table reads is kept (`rebuiltParts`).
 */
export const neededPart = (name: string): boolean => NEEDED.has(name) || WORKSHEET.test(name);

/** What the workbook's parts have used so far: elements in all and by tree entry, merged cells, bytes. */
interface Budget { elements: number; seen: Map<Kept, number>; mergedCells: number; bytes: number }
/**
 * A sheet's part as exceljs finds it: `xl/` and the target, less any leading space or `/xl/`. exceljs strips them with
 * `/^(\s|\/xl\/)+/`, which overflows the stack on a few million of them; this walks them instead.
 */
function sheetPath(target: string): string {
  let at = 0;
  for (;;) {
    if (/\s/.test(target.charAt(at))) at += 1;
    else if (target.startsWith('/xl/', at)) at += 4;
    else return `xl/${target.slice(at)}`;
  }
}

/** Whether to keep an element its tree allows, asked before it is counted; one not kept is dropped with all in it. */
type Keep = (name: string, attributes: Record<string, string>) => boolean;

/**
 * The parts exceljs gets, rebuilt from the parts the table needs (`raw`, by name, as inflated; `names` are all the
 * zip's parts): the relationships, styles and strings, the workbook with one sheet, and that sheet's worksheet. The
 * sheet is the first listed whose relationship names a worksheet the zip holds, so a chart sheet before it is passed
 * over, as exceljs passes it over. The part is found as exceljs finds it: `xl/` and the target, less any leading
 * space or `/xl/`, the last relationship of an id winning. A first sheet in a part the zip holds that exceljs reads
 * and the table does not is refused rather than passed over. No other worksheet is read. Each part leaves `raw` as
 * it is rebuilt, the rest after.
 */
export function rebuiltParts(
  Parser: typeof import('saxes').SaxesParser,
  raw: Map<string, Uint8Array>,
  names: Set<string>,
): Record<string, Uint8Array> {
  const budget: Budget = { elements: 0, seen: new Map(), mergedCells: 0, bytes: 0 };
  const parts: Record<string, Uint8Array> = {};
  const decoder = new TextDecoder();
  const rebuild = (name: string, kind: PartKind, keep?: Keep): void => {
    const bytes = raw.get(name);
    raw.delete(name);
    if (bytes) parts[name] = rebuiltPart(Parser, decoder.decode(bytes), kind, budget, keep);
  };
  // By relationship id, the worksheet each names, resolved once (a sheet dropped costs one lookup): null for a part
  // the zip holds that exceljs reads as a worksheet and the table does not.
  const worksheets = new Map<string, string | null | undefined>();
  let sheet: string | undefined;
  const keeps: Partial<Record<keyof typeof PARTS, Keep>> = {
    'xl/_rels/workbook.xml.rels': (name, a) => {
      if (name === 'Relationship' && a.Id !== undefined && a.Target !== undefined) {
        const path = sheetPath(a.Target);
        worksheets.set(a.Id, WORKSHEET.test(path) ? path : EXCELJS_WORKSHEET.test(path) && names.has(path) ? null : undefined);
      }
      return true;
    },
    'xl/workbook.xml': (name, a) => {
      if (name !== 'sheet') return true;
      if (sheet !== undefined || a['r:id'] === undefined) return false;
      const path = worksheets.get(a['r:id']);
      if (path === null) throw unreadable(undefined, 'its first sheet is in a part the table does not read');
      if (path === undefined || !raw.has(path)) return false;
      sheet = path;
      return true;
    },
  };
  for (const [name, kind] of Object.entries(PARTS) as [keyof typeof PARTS, PartKind][]) rebuild(name, kind, keeps[name]);
  if (sheet !== undefined) rebuild(sheet, 'worksheet');
  raw.clear();
  return parts;
}

const local = (name: string): string => name.slice(name.indexOf(':') + 1);
/** Text escaped so it parses back as it was read: a CR, and in an attribute a line break or tab, as references. */
const escaped = (text: string, attribute = false): string => {
  if (!(attribute ? /[&<>"\r\n\t]/ : /[&<>\r]/).test(text)) return text;
  const marked = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
  return attribute ? marked.replace(/"/g, '&quot;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;') : marked;
};

/**
 * A part parsed with the parser exceljs uses and written again with only the elements and attributes of its
 * tree, so comments, entities or stray tags cannot carry anything else through. Elements, merged cells and
 * bytes are counted against the workbook's `budget` as they are read and written.
 */
function rebuiltPart(
  Parser: typeof import('saxes').SaxesParser,
  xml: string,
  kind: PartKind,
  budget: Budget,
  keepIf?: Keep,
): Uint8Array {
  const tree = TREES[kind];
  // Written as bytes a 64 KB piece at a time: millions of small appends to one string hold millions of rope nodes.
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let out = '';
  const flush = (): void => {
    const bytes = encoder.encode(out);
    if ((budget.bytes += bytes.length) > MAX_XLSX_INFLATED) throw tooBig();
    chunks.push(bytes);
    out = '';
  };
  // A start tag is left open until something goes in it, so an empty element is written as `<row/>`.
  let pending = false;
  const write = (text: string): void => {
    // Characters are at most the bytes they encode to, so this refuses before encoding what cannot fit.
    if (budget.bytes + out.length + text.length > MAX_XLSX_INFLATED) throw tooBig();
    out += pending ? `>${text}` : text;
    pending = false;
    if (out.length >= 65536) flush();
  };
  // Escaped a piece at a time, so a long value is never held escaped whole; no piece ends inside a surrogate pair.
  const writeEscaped = (text: string, attribute = false): void => {
    for (let i = 0; i < text.length; ) {
      let end = Math.min(i + 65536, text.length);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end++;
      write(escaped(text.slice(i, end), attribute));
      i = end;
    }
  };
  // The local name of each open element kept, or null under one dropped.
  const open: (string | null)[] = [];
  const parser = new Parser();
  // The parser's own errors mean a broken part; a limit a handler throws passes through as it is.
  parser.on('error', (cause) => {
    throw unreadable(cause);
  });
  // Reset once each element's attributes are all read (`opentag`).
  let attributeCount = 0;
  parser.on('attribute', () => {
    if (++attributeCount > MAX_XLSX_ATTRIBUTES) throw new Error(`the xlsx file gives one element more than ${MAX_XLSX_ATTRIBUTES} attributes`);
  });
  const charge = (n: number): void => {
    if ((budget.elements += n) > MAX_XLSX_ELEMENTS) throw new Error(`the workbook holds more than ${MAX_XLSX_ELEMENTS.toLocaleString('en')} elements the table reads`);
  };
  parser.on('opentag', (node) => {
    attributeCount = 0;
    const parent = open.at(-1);
    const name = local(node.name);
    if (parent === undefined && name !== kind) throw unreadable();
    const spec = parent !== null && (parent === undefined || tree[parent].kids?.includes(name)) ? tree[name] : undefined;
    const attributes = node.attributes as Record<string, string>;
    const keep = !!spec && (keepIf?.(name, attributes) ?? true);
    open.push(keep ? name : null);
    if (!keep) return;
    const max = spec.max ?? MAX_XLSX_ENTRIES;
    const count = (budget.seen.get(spec) ?? 0) + 1;
    budget.seen.set(spec, count);
    if (count > max) throw new Error(`the workbook holds more than ${max.toLocaleString('en')} ${spec.what ?? `<${name}> elements`}`);
    charge(1);
    // exceljs keeps rows, cells and sheets in arrays indexed by number: a number past the grid makes them vast.
    if (name === 'row' && attributes.r !== undefined && !isRow(attributes.r)) throw notCell(`row ${attributes.r}`);
    if (name === 'c' && attributes.r !== undefined && !cellAt(attributes.r)) throw notCell(attributes.r);
    // The one sheet kept is numbered 1, whatever number it gave.
    if (name === 'sheet') attributes.sheetId = '1';
    if (name === 'mergeCell') {
      const covered = mergedCells(attributes.ref ?? '');
      if ((budget.mergedCells += covered) > MAX_XLSX_MERGED_CELLS) throw new Error(`the workbook merges more than ${MAX_XLSX_MERGED_CELLS.toLocaleString('en')} cells`);
      charge(covered);
    }
    write(`<${node.name}`);
    for (const k in attributes) {
      // The root keeps its namespace declarations, which prefixed names (`r:id`) need.
      const kept = parent === undefined ? k === 'xmlns' || k.startsWith('xmlns:') : !!spec.attrs?.includes(k);
      if (!kept) continue;
      write(` ${k}="`);
      writeEscaped(attributes[k], true);
      write('"');
    }
    pending = true;
  });
  // exceljs reads no CDATA, so none is kept.
  parser.on('text', (t) => {
    const at = open.at(-1);
    if (at && tree[at].text) writeEscaped(t);
  });
  // The part is written again as XML 1.0, where 1.1's control characters are not allowed.
  parser.on('xmldecl', (decl) => {
    if (decl.version !== undefined && decl.version !== '1.0') throw new Error('the xlsx file uses an XML version other than 1.0, which it cannot read');
  });
  parser.on('closetag', (node) => {
    if (!open.pop()) return;
    const empty = pending;
    pending = false;
    write(empty ? '/>' : `</${node.name}>`);
  });
  // Not closed, as exceljs does not close it: exceljs decides what to make of a part cut off or empty.
  parser.write(xml);
  if (pending) out += '>';
  flush();
  return joined(chunks);
}

// exceljs reads more forms (`A1$`, `&#49;` before the XML is decoded): any reference not plainly a cell is refused.
const notRange = (ref: string): Error => new Error(`the worksheet merges "${ref.slice(0, 40)}", which is not a cell range`);
const notCell = (ref: string): Error => new Error(`the worksheet names "${ref.slice(0, 40)}", which is not a cell in the sheet`);

const ROW = /^[1-9]\d{0,6}$/;
const CELL = /^\$?([A-Z]{1,3})\$?(\d+)$/;
/** Whether `text` is a row number within Excel's 1,048,576 rows. */
const isRow = (text: string): boolean => ROW.test(text) && Number(text) <= EXCEL_ROWS;

/** A cell reference's column and row, 1-based (`B3` is [2, 3]), within Excel's 16,384 × 1,048,576 grid. */
function cellAt(ref: string): [number, number] | undefined {
  const m = CELL.exec(ref);
  const col = m ? [...m[1]].reduce((c, ch) => c * 26 + ch.charCodeAt(0) - 64, 0) : 0;
  return m && col <= 16384 && isRow(m[2]) ? [col, Number(m[2])] : undefined;
}

/** Cells a merged range (`A1:C2`) covers. */
function mergedCells(ref: string): number {
  const ends = ref.split(':').map(cellAt);
  if (ends.length > 2 || ends.some((e) => !e)) throw notRange(ref);
  const [from, to = from] = ends as [number, number][];
  return (Math.abs(to[0] - from[0]) + 1) * (Math.abs(to[1] - from[1]) + 1);
}
