/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** STEP text helpers: records appended to a file that `@ifc-lite/create` has started. */

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];

export function num(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`Not a finite number: ${value}`);
  const text = value.toFixed(7).replace(/0+$/, '');
  return text === '-0.' ? '0.' : text;
}

/** ISO 10303-21 string: quotes doubled, anything outside printable ASCII as \X2\. */
export function str(text: string): string {
  const body = text.replace(/\\/g, '\\\\').replace(/'/g, "''")
    .replace(/[^\x20-\x7e]+/g, (run) => `\\X2\\${[...run].map((c) => c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')).join('')}\\X0\\`);
  return `'${body}'`;
}

export const ref = (id: number): string => `#${id}`;
export const list = (ids: readonly number[]): string => `(${ids.map(ref).join(',')})`;

/** Appends records to a finished STEP file and closes it again. */
export class StepAppender {
  private head: string;
  private readonly tail: string;
  private readonly lines: string[] = [];
  private readonly shared = new Map<string, number>();
  private next: number;

  constructor(content: string) {
    const end = content.lastIndexOf('ENDSEC;');
    if (end < 0) throw new Error('No DATA section to append to');
    this.head = content.slice(0, end);
    this.tail = content.slice(end);
    let max = 0;
    for (const match of this.head.matchAll(/^#(\d+)=/gm)) max = Math.max(max, Number(match[1]));
    if (max === 0) throw new Error('The STEP file has no records');
    this.next = max + 1;
  }

  /** First id of a record in the started file whose text matches, or undefined. */
  find(pattern: RegExp): number | undefined {
    const match = pattern.exec(this.head);
    return match ? Number(match[1]) : undefined;
  }

  /** Changes one record the creator wrote with fixed text. */
  amend(before: string, after: string): void {
    if (this.head.split(before).length !== 2) throw new Error(`Not exactly one record contains ${before}`);
    this.head = this.head.replace(before, () => after);
  }

  emit(type: string, attributes: string): number {
    const id = this.next++;
    this.lines.push(`#${id}=${type.toUpperCase()}(${attributes});`);
    return id;
  }

  /** One record for every equal text: points, directions, materials. */
  share(type: string, attributes: string): number {
    const key = `${type}(${attributes})`;
    let id = this.shared.get(key);
    if (id === undefined) {
      id = this.emit(type, attributes);
      this.shared.set(key, id);
    }
    return id;
  }

  finish(): string {
    return `${this.head}${this.lines.join('\n')}\n${this.tail}`;
  }
}
