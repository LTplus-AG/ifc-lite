/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Slice from `marker` up to the next `pub fn`, or '' when `marker` is absent. */
function fnBody(source, marker, from = 0) {
  const start = source.indexOf(marker, from);
  if (start === -1) return '';
  const next = source.indexOf('pub fn ', start + marker.length);
  return source.slice(start, next === -1 ? undefined : next);
}

function parseUintArray(raw, label) {
  const tokens = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return tokens.map((token) => {
    if (!/^\d+$/.test(token)) {
      throw new Error(`rust-schema-names: non-integer ${label} entry "${token}"`);
    }
    return Number(token);
  });
}

/**
 * Uppercase name -> variant for every slot of `IfcType::from_canonical_name`.
 * Supports both the compact tag-table layout (`SLOT_TAGS` + `KNOWN_UPPER_BLOB`
 * + `KNOWN_NAME_OFFSETS`) and the legacy `match` layout (`from_canonical_name`
 * + `as_str()` arms) used by older fixtures (#7914).
 */
function compactCanonicalNameSlots(schemaSource, lookup) {
  const slotTagsMatch = lookup.match(/const SLOT_TAGS:\s*\[u16;\s*(\d+)\]\s*=\s*\[([^\]]*)\];/);
  if (!slotTagsMatch) return null;
  const blobMatch = schemaSource.match(/const KNOWN_UPPER_BLOB:\s*&'static str\s*=\s*"([^"]*)";/);
  const offsetsMatch = schemaSource.match(
    /const KNOWN_NAME_OFFSETS:\s*\[u(?:16|32);\s*(\d+)\]\s*=\s*\[([^\]]*)\];/,
  );
  const enumMatch = schemaSource.match(/\benum IfcType\s*\{([\s\S]*?)\n\}/);
  if (!blobMatch || !offsetsMatch || !enumMatch) {
    throw new Error('rust-schema-names: compact SLOT_TAGS found without matching IfcType table constants');
  }
  const declaredSlotCount = Number(slotTagsMatch[1]);
  const declaredOffsetCount = Number(offsetsMatch[1]);
  const blob = blobMatch[1];
  const offsets = parseUintArray(offsetsMatch[2], 'KNOWN_NAME_OFFSETS');
  const variants = [...enumMatch[1].matchAll(/^\s+(Ifc[A-Za-z0-9]+),$/gm)].map((match) => match[1]);
  const slotTags = parseUintArray(slotTagsMatch[2], 'SLOT_TAGS');
  if (offsets.length !== declaredOffsetCount || offsets.length !== variants.length + 1) {
    throw new Error(
      `rust-schema-names: KNOWN_NAME_OFFSETS length ${offsets.length} does not match declared ${declaredOffsetCount} / ${variants.length + 1} variants+1`,
    );
  }
  if (slotTags.length !== declaredSlotCount || slotTags.length !== variants.length) {
    throw new Error(
      `rust-schema-names: SLOT_TAGS length ${slotTags.length} does not match declared ${declaredSlotCount} / ${variants.length} variants`,
    );
  }
  const slots = new Map();
  const seenTags = new Uint8Array(variants.length);
  for (const tag of slotTags) {
    const variant = variants[tag];
    const start = offsets[tag];
    const end = offsets[tag + 1];
    if (
      variant === undefined ||
      start === undefined ||
      end === undefined ||
      start >= end ||
      end > blob.length
    ) {
      throw new Error(`rust-schema-names: SLOT_TAGS entry ${tag} is out of bounds`);
    }
    if (seenTags[tag]) {
      throw new Error(`rust-schema-names: duplicate SLOT_TAGS entry ${tag} (${variant})`);
    }
    seenTags[tag] = 1;
    const upper = blob.slice(start, end);
    const expectedUpper = variant.toUpperCase();
    if (upper !== expectedUpper) {
      throw new Error(
        `rust-schema-names: packed name "${upper}" at tag ${tag} disagrees with variant ${variant} (expected "${expectedUpper}")`,
      );
    }
    slots.set(upper, variant);
  }
  return slots;
}

function canonicalNameSlots(schemaSource) {
  const lookup = fnBody(schemaSource, 'fn from_canonical_name');
  const compact = compactCanonicalNameSlots(schemaSource, lookup);
  if (compact !== null) return compact;
  const variants = [...lookup.matchAll(/^\s+\d+\s*=>\s*Self::(Ifc[A-Za-z0-9]+),/gm)].map(
    (match) => match[1],
  );
  if (variants.length === 0) return new Map();

  // `UnknownIfcType` also has an `as_str`; the enum's own one has the Unknown arm.
  let asStr = '';
  for (let at = schemaSource.indexOf('pub fn as_str'); at !== -1; ) {
    const body = fnBody(schemaSource, 'pub fn as_str', at);
    if (body.includes('Self::Unknown(')) {
      asStr = body;
      break;
    }
    at = schemaSource.indexOf('pub fn as_str', at + 1);
  }
  // rustfmt wraps long arms as `Self::X => {\n "IFCX"\n }`.
  const spelling = new Map(
    [...asStr.matchAll(/Self::(Ifc[A-Za-z0-9]+)\s*=>\s*(?:\{\s*)?"(IFC[A-Z0-9]+)"/g)].map(
      (match) => [match[1], match[2]],
    ),
  );
  const slots = new Map();
  for (const variant of variants) {
    const name = spelling.get(variant);
    if (name === undefined) {
      throw new Error(`rust-schema-names: from_canonical_name slot Self::${variant} has no as_str arm`);
    }
    slots.set(name, variant);
  }
  return slots;
}

/** Uppercase names `IfcType::from_str` resolves to a real variant. */
export function generatedNames(schemaSource) {
  return new Set(canonicalNameSlots(schemaSource).keys());
}

/** Names in the canonical schema catalog, excluding supplemental variants. */
export function canonicalGeneratedNames(schemaSource) {
  const allStart = schemaSource.indexOf('pub static ALL:');
  if (allStart === -1) return new Set();
  const allEnd = schemaSource.indexOf('];', allStart);
  if (allEnd === -1) return new Set();
  const variants = new Set(
    [...schemaSource.slice(allStart, allEnd).matchAll(/IfcType::(Ifc[A-Za-z0-9]+)/g)].map(
      (match) => match[1],
    ),
  );
  return new Set(
    [...canonicalNameSlots(schemaSource)]
      .filter(([, variant]) => variants.has(variant))
      .map(([name]) => name),
  );
}
