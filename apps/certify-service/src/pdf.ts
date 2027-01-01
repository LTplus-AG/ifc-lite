/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Renders a signed receipt as a PDF. The receipt itself is attached, because only that can be verified. */

import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';
import type { CertifyReceipt, ReceiptVerdict } from '@ifc-lite/certify-receipt';

const PAGE = { width: 595.28, height: 841.89, margin: 48 };
const INK = rgb(0.067, 0.067, 0.063);
const GREY = rgb(0.42, 0.42, 0.39);
const LISTED_FINDINGS = 40;

const VERDICTS: Record<ReceiptVerdict, { title: string; line: string }> = {
  pass: { title: 'IFC compliance certificate', line: 'PASS. Every check ran to the end and found nothing.' },
  fail: { title: 'IFC compliance report', line: 'FAIL. The file breaks rules of its schema.' },
  incomplete: { title: 'IFC compliance report', line: 'INCOMPLETE. This file was not fully checked. This is not a pass.' },
  unsupported: { title: 'IFC compliance report', line: 'UNSUPPORTED. There are no verified rules for this schema.' },
};

/** For an incomplete file on which no program ran. The page says the same. */
const NOT_CHECKED = 'INCOMPLETE. No check program ran, so this file was not checked. This is not a pass, and it says nothing about the quality of the file.';

interface Style {
  font: PDFFont;
  size: number;
  color?: typeof INK;
  indent?: number;
}

/** A cursor that wraps text and starts new pages. */
class Writer {
  private page!: PDFPage;
  private y = 0;
  private readonly glyphs = new Map<PDFFont, Set<number>>();

  constructor(private readonly document: PDFDocument) {
    this.newPage();
  }

  private newPage(): void {
    this.page = this.document.addPage([PAGE.width, PAGE.height]);
    this.y = PAGE.height - PAGE.margin;
  }

  /** The standard fonts cover Latin text only. Other characters become `?`. */
  private printable(text: string, font: PDFFont): string {
    let glyphs = this.glyphs.get(font);
    if (!glyphs) this.glyphs.set(font, glyphs = new Set(font.getCharacterSet()));
    return Array.from(text.replace(/\s+/g, ' '), char => (glyphs.has(char.codePointAt(0)!) ? char : '?')).join('');
  }

  /** Cuts a word into pieces that fit. Measures each character once, so the time is linear in the length of the word. */
  private pieces(word: string, font: PDFFont, size: number, width: number): string[] {
    if (font.widthOfTextAtSize(word, size) <= width) return [word];
    const pieces: string[] = [];
    let start = 0, used = 0;
    for (let i = 0; i < word.length; i++) {
      // With the kerning between a character and the one before it.
      const advance = i === start ? font.widthOfTextAtSize(word[i], size) : font.widthOfTextAtSize(word.slice(i - 1, i + 1), size) - font.widthOfTextAtSize(word[i - 1], size);
      if (i > start && used + advance > width) {
        pieces.push(word.slice(start, i));
        start = i;
        used = font.widthOfTextAtSize(word[i], size);
      } else used += advance;
    }
    return [...pieces, word.slice(start)];
  }

  private wrap(text: string, font: PDFFont, size: number, width: number): string[] {
    const lines: string[] = [];
    let line = '';
    for (const whole of text.split(' ')) {
      const pieces = this.pieces(whole, font, size, width), word = pieces.pop()!;
      if (pieces.length > 0) {
        if (line) lines.push(line);
        for (const piece of pieces) lines.push(piece);
        line = '';
      }
      const longer = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(longer, size) <= width) line = longer;
      else { lines.push(line); line = word; }
    }
    return line ? [...lines, line] : lines;
  }

  text(text: string, { font, size, color = INK, indent = 0 }: Style): void {
    for (const line of this.wrap(this.printable(text, font), font, size, PAGE.width - 2 * PAGE.margin - indent)) {
      if (this.y - size < PAGE.margin) this.newPage();
      this.y -= size * 1.4;
      this.page.drawText(line, { x: PAGE.margin + indent, y: this.y, size, font, color });
    }
  }

  gap(height: number): void {
    this.y -= height;
  }

  rule(): void {
    if (this.y - 20 < PAGE.margin) this.newPage();
    this.y -= 10;
    this.page.drawLine({ start: { x: PAGE.margin, y: this.y }, end: { x: PAGE.width - PAGE.margin, y: this.y }, thickness: 0.75, color: INK });
    this.y -= 4;
  }
}

export async function renderCertificate(receipt: CertifyReceipt): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  const [sans, bold, mono] = [
    await document.embedFont(StandardFonts.Helvetica), await document.embedFont(StandardFonts.HelveticaBold), await document.embedFont(StandardFonts.Courier),
  ];
  const { model, coverage, verifier, signature, findings, findingsTotal } = receipt;
  const { title, line } = VERDICTS[receipt.verdict];
  const notChecked = receipt.verdict === 'incomplete' && Object.keys(verifier.binarySha256s).length === 0;
  const issued = new Date(receipt.issuedAt);
  document.setTitle(title);
  document.setAuthor(receipt.issuer);
  document.setProducer('certify-service');
  document.setCreationDate(issued);
  document.setModificationDate(issued);

  const out = new Writer(document);
  const field = (name: string, value: string) => {
    out.text(name, { font: sans, size: 8, color: GREY });
    out.text(value, { font: mono, size: 9 });
    out.gap(3);
  };
  const section = (name: string) => { out.rule(); out.text(name, { font: bold, size: 12 }); out.gap(4); };

  out.text(title, { font: bold, size: 22 });
  out.gap(4);
  out.text(notChecked ? NOT_CHECKED : line, { font: bold, size: 12 });
  out.text(`Issued by ${receipt.issuer} on ${receipt.issuedAt}`, { font: sans, size: 9, color: GREY });

  section('File');
  field('SHA-256', model.sha256);
  field('Size', `${model.bytes} bytes`);
  field('Declared schema', model.declaredSchema.join(', ') || '(none)');
  // Incomplete without a schema: the file was left open before anything of it was read.
  field('Checked against', model.schema ?? (receipt.verdict === 'incomplete' ? 'nothing, because the file was not checked' : '(no verified rules)'));
  field('View definition claimed in the header (not checked)', model.headerViewDefinition ?? '(none)');

  section('Coverage');
  // Zeros here would look like a result.
  if (!notChecked) {
    field('Entity WHERE rules compiled', `${coverage.whereCompiled} of ${coverage.whereTotal}`);
    field('Rule applications', `${coverage.whereApplications}, of which ${coverage.whereUnknown} UNKNOWN`);
    field('Records and fields', `${coverage.records} records, ${coverage.fields} fields`);
    field('Local placements', `${coverage.placements.total} (${coverage.placements.rational} rational, ${coverage.placements.irrational} irrational, ${coverage.placements.errors} errors)`);
  }
  if (coverage.skippedRules.length) field('WHERE rules without a program', coverage.skippedRules.join(', '));
  for (const item of coverage.notEvaluated) field('No answer', item);
  out.text('Outside the scope of this check', { font: sans, size: 8, color: GREY });
  for (const item of coverage.outOfScope) out.text(`- ${item}`, { font: sans, size: 9 });

  section(notChecked ? 'Findings' : `Findings: ${findingsTotal}`);
  if (findingsTotal === 0) out.text(notChecked ? 'None, because the file was not checked.' : 'None.', { font: sans, size: 9 });
  for (const { rule, instance, entity, message, byteStart, byteEnd } of findings.slice(0, LISTED_FINDINGS)) {
    const place = [instance !== undefined ? `#${instance}` : '', entity ?? '', byteStart !== undefined ? `bytes ${byteStart}-${byteEnd}` : ''].filter(Boolean).join('  ');
    out.text(`${rule}  ${place}`, { font: mono, size: 8 });
    out.text(message, { font: sans, size: 8, color: GREY, indent: 10 });
    out.gap(2);
  }
  if (findingsTotal > LISTED_FINDINGS) out.text(`${findingsTotal - LISTED_FINDINGS} more. The attached receipt lists ${findings.length}.`, { font: sans, size: 9 });

  section('Verifier and signature');
  field('rattle-ifc commit', verifier.rattleIfcCommit);
  field('Release manifest SHA-256', verifier.manifestSha256);
  for (const [name, hash] of Object.entries({ ...verifier.binarySha256s, ...verifier.bundleSha256s })) field(name, hash);
  field('Key id', signature.keyId);
  field('Ed25519 signature', signature.value);
  out.gap(4);
  out.text(
    'This PDF is a rendering and is not signed itself. The signed receipt is attached as receipt.json. Check it together with the IFC file at '
    + `${receipt.issuer}/verify or with "ifc-lite verify-receipt". The result covers the listed EXPRESS rules only. It is not a buildingSMART certification and says nothing about the design.`,
    { font: sans, size: 8, color: GREY },
  );
  await document.attach(new TextEncoder().encode(`${JSON.stringify(receipt, null, 2)}\n`), 'receipt.json', {
    mimeType: 'application/json', description: 'Signed receipt (ifc-certify-receipt/v1)', creationDate: issued, modificationDate: issued,
  });
  return document.save();
}
