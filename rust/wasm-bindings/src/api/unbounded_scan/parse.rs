// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Pure STEP attribute, placement-transform, and GUID helpers for
//! [`super::UnboundedStreamScanner`].

use ifc_lite_core::hash::fnv1a64;
use super::point_lists::step_number;
use ifc_lite_core::parser::skip_step_trivia;
use ifc_lite_core::step_encoding::{decode_step_literal, step_string_literal_end};
use ifc_lite_core::IfcType;
use ifc_lite_processing::style::default_color_for_type;

pub(super) const REL_PROPS: u8 = 1;
pub(super) const REL_TYPES: u8 = 2;
pub(super) const REL_MATERIALS: u8 = 3;
pub(super) const REL_AGGREGATES: u8 = 4;
pub(super) const REL_CONTAINED: u8 = 5;
pub(super) const REL_VOIDS: u8 = 6;
pub(super) const REL_STYLED_ITEM: u8 = 7;
pub(super) const REL_INDEXED_MAP: u8 = 8;
pub(super) const REL_INDEXED_TEXTURE_MAP: u8 = 9;
pub const SPATIAL_PROJECT: u8 = 1;
#[cfg(test)]
pub const SPATIAL_SITE: u8 = 2;
#[cfg(test)]
pub const SPATIAL_BUILDING: u8 = 3;
pub const SPATIAL_STOREY: u8 = 4;
pub(super) const K_SPATIAL_FIRST: u8 = 10;
pub(super) const K_SPATIAL_LAST: u8 = 15;
pub(super) const K_SKIP_BODY: u8 = 16;
pub(super) const K_POINT: u8 = 17;
pub(super) const K_DIR: u8 = 18;
pub(super) const K_AXIS3D: u8 = 19;
pub(super) const K_AXIS2D: u8 = 20;
pub(super) const K_LOCAL_PLACE: u8 = 21;
pub(super) const K_REP_MAP: u8 = 22;
pub(super) const K_MAPPED_ITEM: u8 = 23;
pub(super) const K_SHAPE_REP: u8 = 24;
pub(super) const K_PROD_SHAPE: u8 = 25;
pub(super) const K_UNIT_ASSIGN: u8 = 26;
pub(super) const K_OPENING: u8 = 27;
pub(super) const K_CONTEXT: u8 = 28;
pub(super) const REL_MATERIAL_DEF: u8 = 29;
pub(super) const K_FACE_SET: u8 = 30;
pub(super) const K_POINT_LIST: u8 = 31;
pub(super) const IDENTITY_AFFINE: [f64; 12] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

/// Outcome of reading an optional `#id` attribute: distinguishes explicit `$`/`*`
/// absence from a refused/overflowing/malformed reference token.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub(super) enum RefAttr { Absent, Valid(u32), Refused }

#[inline] #[cfg_attr(wasm_core_opt_size, optimize(size))]
fn is_guid_char(b: u8) -> bool { b.is_ascii_alphanumeric() || b == b'_' || b == b'$' }

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn skip_trivia(s: &[u8], i: usize) -> Option<usize> { skip_step_trivia(s, i) }

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn find_byte(s: &[u8], b: u8) -> Option<usize> {
    let mut i = 0;
    while i < s.len() { if s[i] == b { return Some(i); } i += 1; }
    None
}

/// Offset of the first attribute's opening quote, skipping leading STEP trivia.
#[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn guid_literal_start(body: &[u8]) -> Option<usize> {
    let i = skip_trivia(body, find_byte(body, b'(')? + 1)?;
    (body.get(i) == Some(&b'\'')).then_some(i)
}

/// Extract FNV-1a 64-bit hash of attribute 0 if it is a valid 22-char IFC GlobalId string.
#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn extract_guid_hash64(body: &[u8], streamed_boundary: Option<u8>) -> Option<u64> {
    let i = guid_literal_start(body)?;
    let end = step_string_literal_end(body, i)?;
    let boundary = streamed_boundary.or_else(|| body.get(skip_trivia(body, end)?).copied())?;
    if !matches!(boundary, b',' | b')') { return None; }
    let decoded = decode_step_literal(&body[i..end])?;
    let guid = decoded.as_bytes();
    (guid.len() == 22 && guid.iter().copied().all(is_guid_char)).then(|| fnv1a64(guid))
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
fn skip_step_quote(s: &[u8], start: usize) -> usize {
    step_string_literal_end(s, start).unwrap_or(s.len())
}

/// Strip leading and trailing STEP whitespace and `/* ... */` comments without
/// touching comment-like markers inside single-quoted STEP strings.
#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn trim_step_trivia(s: &[u8]) -> &[u8] {
    let Some(start) = skip_trivia(s, 0) else { return &[]; };
    let (mut i, mut end) = (start, start);
    while let Some(next) = skip_trivia(s, i) {
        i = next;
        let Some(&b) = s.get(i) else { break; };
        i = if b == b'\'' { skip_step_quote(s, i) } else { i + 1 };
        end = i;
    }
    s.get(start..end).unwrap_or(&[])
}

/// Locate the trimmed byte slice of top-level argument `slot` (0-based) inside `(a0, a1, ...)`.
#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn top_level_attr(body: &[u8], slot: usize) -> Option<&[u8]> {
    let open = find_byte(body, b'(')?;
    let (mut i, mut cur_slot, mut depth, mut seg_start) = (open + 1, 0usize, 0u32, open + 1);
    while let Some(next) = skip_trivia(body, i) {
        i = next;
        let &b = body.get(i)?;
        if b == b'\'' { i = skip_step_quote(body, i); continue; }
        if b == b'(' { depth += 1; }
        else if b == b')' {
            if depth == 0 { return (cur_slot == slot).then(|| trim_step_trivia(body.get(seg_start..i).unwrap_or(&[]))); }
            depth -= 1;
        } else if b == b',' && depth == 0 {
            if cur_slot == slot { return Some(trim_step_trivia(body.get(seg_start..i).unwrap_or(&[]))); }
            cur_slot += 1; seg_start = i + 1;
        }
        i += 1;
    }
    None
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
fn parse_hash_digits(s: &[u8], start: usize) -> (Option<u32>, usize) {
    let (mut i, mut acc) = (start, 0u64);
    while let Some(&d) = s.get(i) {
        if !d.is_ascii_digit() { break; }
        if acc <= 0xFFFF_FFFF { acc = acc * 10 + u64::from(d - b'0'); }
        i += 1;
    }
    let id = (i > start && acc > 0 && acc <= 0xFFFF_FFFF).then_some(acc as u32);
    (id, i)
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn parse_opt_ref(tok: &[u8]) -> RefAttr {
    let t = trim_step_trivia(tok);
    if t == b"$" || t == b"*" { return RefAttr::Absent; }
    if t.first() != Some(&b'#') { return RefAttr::Refused; }
    let (id, end) = parse_hash_digits(t, 1);
    if end != t.len() { return RefAttr::Refused; }
    id.map_or(RefAttr::Refused, RefAttr::Valid)
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn parse_opt_ref_at(body: &[u8], slot: usize) -> RefAttr {
    match top_level_attr(body, slot) {
        Some(tok) => parse_opt_ref(tok),
        None => RefAttr::Absent,
    }
}

/// Extract all valid `u32` `#id` references from a list attribute `(#1, #2, ...)` or single `#1`,
/// skipping STEP `/* ... */` comments and `'...'` string literals.
#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
fn parse_refs_in_slice(slice: &[u8], out: &mut Vec<u32>) -> bool {
    let mut refused = false;
    let mut i = 0usize;
    while let Some(next) = skip_trivia(slice, i) {
        i = next;
        let Some(&b) = slice.get(i) else { break; };
        if b == b'\'' { i = skip_step_quote(slice, i); }
        else if b == b'#' {
            let (id, next_i) = parse_hash_digits(slice, i + 1);
            if let Some(v) = id { super::wire::push_u32(out, v); } else { refused = true; }
            i = next_i;
        } else { i += 1; }
    }
    refused
}

/// True if at least one reference was refused, so the list is incomplete.
#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn parse_ref_list_at(body: &[u8], slot: usize, out: &mut Vec<u32>) -> bool {
    out.clear();
    top_level_attr(body, slot).is_some_and(|slice| parse_refs_in_slice(slice, out))
}

// Lexer offsets point just past opening quotes. Only the selected slot matters.
#[cfg_attr(wasm_core_opt_size, optimize(size))] fn literal_clipped(body: &[u8], literal: &[u8], clipped: &[u32]) -> bool {
    let Some(content) = literal.strip_prefix(b"'") else { return false; };
    clipped.iter().any(|&start| {
        body.get(start as usize..).is_some_and(|s| s.as_ptr() == content.as_ptr())
    })
}

/// An absent label defaults to empty. A clipped label is unknown, even if
/// its captured prefix would decode to a valid representation identifier.
#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn decoded_attr<'a>(body: &'a [u8], slot: usize, clipped: &[u32]) -> Option<std::borrow::Cow<'a, str>> {
    let literal = top_level_attr(body, slot).unwrap_or_default();
    if literal_clipped(body, literal, clipped) { return None; }
    Some(decode_step_literal(literal).unwrap_or_default())
}

#[cfg_attr(wasm_core_opt_size, optimize(size))] fn hex_nibble(b: u8) -> Option<u32> {
    match b {
        b'0'..=b'9' => Some(u32::from(b - b'0')),
        b'a'..=b'f' | b'A'..=b'F' => Some(u32::from((b | 0x20) - b'a') + 10),
        _ => None,
    }
}

/// Trim any STEP escape sequence cut mid-token when string capture hit `MAX_REC_STRING_BYTES`,
/// closing any active `\X2\` / `\X4\` run with `\X0\` only on complete Unicode character boundaries
/// (never keeping a lone UTF-16 high surrogate or an empty escape run).
#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn close_truncated_step_string(body: &mut Vec<u8>, str_start: usize) {
    if str_start >= body.len() { return; }
    let (mut i, mut safe_end, mut hex_unit, mut hex_nibbles, mut hex_val, mut hex_has_char) =
        (str_start, str_start, 0usize, 0usize, 0u32, false);
    let len = body.len();
    while let Some(&b) = body.get(i) {
        let (b1, b2, b3) = (
            body.get(i + 1).copied().unwrap_or(0),
            body.get(i + 2).copied().unwrap_or(0),
            body.get(i + 3).copied().unwrap_or(0),
        );
        if hex_unit != 0 {
            if b == b'\\' && b1 == b'X' && b2 == b'0' && b3 == b'\\' {
                hex_unit = 0; hex_has_char = false; i += 4; safe_end = i; continue;
            }
            if b == b'\\' { break; }
            i += 1;
            if let Some(d) = hex_nibble(b) {
                hex_val = (hex_val << 4) | d;
                hex_nibbles += 1;
                if hex_nibbles == hex_unit {
                    let u = hex_val; hex_val = 0; hex_nibbles = 0;
                    if !(hex_unit == 4 && (0xD800..=0xDBFF).contains(&u)) {
                        hex_has_char = true; safe_end = i;
                    }
                }
            }
            continue;
        }
        match b {
            b'\'' if b1 == b'\'' => { i += 2; safe_end = i; }
            b'\'' => break,
            b'\\' => match b1 {
                b'\\' => { i += 2; safe_end = i; }
                b'S' if b2 == b'\\' && i + 3 < len => { i += 4; safe_end = i; }
                b'P' if b3 == b'\\' => { i += 4; safe_end = i; }
                b'X' if b2 == b'\\' && i + 4 < len => { i += 5; safe_end = i; }
                b'X' if b3 == b'\\' && matches!(b2, b'2' | b'4' | b'0') => {
                    if b2 == b'0' { i += 4; safe_end = i; }
                    else { hex_unit = if b2 == b'2' { 4 } else { 8 }; hex_nibbles = 0; hex_val = 0; hex_has_char = false; i += 4; }
                }
                _ => break,
            },
            _ => { i += 1; safe_end = i; }
        }
    }
    if let Err(err) = core::str::from_utf8(&body[str_start..safe_end]) {
        if err.error_len().is_none() { safe_end = str_start + err.valid_up_to(); }
    }
    body.truncate(safe_end);
    if hex_unit != 0 && hex_has_char { body.extend_from_slice(b"\\X0\\"); }
}

/// Extract, apostrophe-unescape, and STEP-decode a single-quoted string at `slot`
/// and indicate whether the selected string lost any bytes during capture or decoding.
#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn parse_step_string_at(body: &[u8], slot: usize, clipped: &[u32]) -> Option<(String, bool)> {
    let literal = top_level_attr(body, slot)?;
    let decoded = decode_step_literal(literal)?;
    let mut end = decoded.len().min(256);
    while end > 0 && !decoded.is_char_boundary(end) { end -= 1; }
    let lost = end < decoded.len() || literal_clipped(body, literal, clipped);
    // Copy just the retained prefix so the output never owns the full raw allocation.
    Some((decoded[..end].to_owned(), lost))
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
fn step_coord(bytes: &[u8], i: usize) -> Option<(f64, usize)> {
    let start = skip_trivia(bytes, i)?;
    let (val, len) = step_number(bytes.get(start..)?)?;
    Some((val, skip_trivia(bytes, start + len)?))
}

/// Parse an optional numeric `f64` attribute at `slot` using the canonical STEP number grammar.
#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn parse_f64_at(body: &[u8], slot: usize) -> Option<f64> {
    let tok = top_level_attr(body, slot)?;
    if tok.is_empty() || tok == b"$" || tok == b"*" { return None; }
    let (val, end) = step_coord(tok, 0)?;
    (end == tok.len()).then_some(val)
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
fn expect_byte(body: &[u8], i: usize, expected: u8) -> Option<usize> {
    let pos = skip_trivia(body, i)?;
    (*body.get(pos)? == expected).then_some(pos + 1)
}

/// Parse `((x,y[,z]))` under the canonical coordinate-leaf rule: 2 or 3 finite STEP numbers.
#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn parse_vec3_body(body: &[u8]) -> Option<[f64; 3]> {
    let mut i = expect_byte(body, expect_byte(body, 0, b'(')?, b'(')?;
    let mut out = [0.0f64; 3];
    let mut k = 0usize;
    while k < 3 {
        let (v, next) = step_coord(body, i)?;
        out[k] = v;
        i = next;
        let ch = *body.get(i)?;
        if ch == b',' && k < 2 { i += 1; k += 1; }
        else if ch == b')' && k >= 1 { i += 1; break; }
        else { return None; }
    }
    let after = expect_byte(body, i, b')')?;
    let end = skip_trivia(body, after)?;
    matches!(body.get(end), None | Some(b';')).then_some(out)
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn classify_type(ty: &IfcType) -> u8 {
    match ty {
        IfcType::IfcRelDefinesByProperties => REL_PROPS,
        IfcType::IfcRelDefinesByType => REL_TYPES,
        IfcType::IfcRelAssociatesMaterial => REL_MATERIALS,
        IfcType::IfcMaterialDefinitionRepresentation => REL_MATERIAL_DEF,
        IfcType::IfcRelAggregates => REL_AGGREGATES,
        IfcType::IfcRelContainedInSpatialStructure => REL_CONTAINED,
        IfcType::IfcRelVoidsElement => REL_VOIDS,
        IfcType::IfcStyledItem => REL_STYLED_ITEM,
        IfcType::IfcIndexedColourMap => REL_INDEXED_MAP,
        IfcType::IfcIndexedTextureMap
        | IfcType::IfcIndexedTriangleTextureMap
        | IfcType::IfcIndexedPolygonalTextureMap => REL_INDEXED_TEXTURE_MAP,
        IfcType::IfcProject => K_SPATIAL_FIRST,
        IfcType::IfcSite => K_SPATIAL_FIRST + 1,
        IfcType::IfcBuilding => K_SPATIAL_FIRST + 2,
        IfcType::IfcBuildingStorey => K_SPATIAL_FIRST + 3,
        IfcType::IfcCartesianPointList3D => K_POINT_LIST,
        IfcType::IfcTriangulatedFaceSet | IfcType::IfcTriangulatedIrregularNetwork
        | IfcType::IfcPolygonalFaceSet => K_FACE_SET,
        IfcType::IfcCartesianPointList2D | IfcType::IfcPolyLoop
        | IfcType::IfcFace | IfcType::IfcFaceOuterBound | IfcType::IfcFaceBound
        | IfcType::IfcClosedShell | IfcType::IfcOpenShell | IfcType::IfcFacetedBrep
        | IfcType::IfcTextureVertexList | IfcType::IfcIndexedPolygonalFace
        | IfcType::IfcIndexedPolygonalFaceWithVoids | IfcType::IfcBSplineSurfaceWithKnots
        | IfcType::IfcBSplineCurveWithKnots => K_SKIP_BODY,
        IfcType::IfcCartesianPoint => K_POINT,
        IfcType::IfcDirection => K_DIR,
        IfcType::IfcAxis2Placement3D => K_AXIS3D,
        IfcType::IfcAxis2Placement2D => K_AXIS2D,
        IfcType::IfcLocalPlacement => K_LOCAL_PLACE,
        IfcType::IfcRepresentationMap => K_REP_MAP,
        IfcType::IfcMappedItem => K_MAPPED_ITEM,
        IfcType::IfcShapeRepresentation => K_SHAPE_REP,
        IfcType::IfcGeometricRepresentationContext | IfcType::IfcGeometricRepresentationSubContext
        | IfcType::IfcRepresentationContext => K_CONTEXT,
        IfcType::IfcProductDefinitionShape => K_PROD_SHAPE,
        IfcType::IfcUnitAssignment => K_UNIT_ASSIGN,
        IfcType::IfcOpeningElement => K_OPENING,
        _ if ty.is_subtype_of(IfcType::IfcFacilityPart) => K_SPATIAL_LAST,
        _ if ty.is_subtype_of(IfcType::IfcFacility) => K_SPATIAL_FIRST + 4,
        _ => 0,
    }
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn body_cap_for_kind(k: u8) -> usize {
    match k {
        // Only the opening parenthesis and the first quoted literal are kept.
        REL_PROPS..=REL_CONTAINED => super::core::MAX_REC_STRING_BYTES + 3,
        K_POINT | K_DIR => 128,
        REL_VOIDS..=REL_INDEXED_TEXTURE_MAP => 4096,
        // The reference to its point list, the first attribute.
        K_FACE_SET => 64,
        K_SKIP_BODY | K_POINT_LIST => 0,
        _ => 16_384,
    }
}

#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn default_rgba8_for_type(ty: IfcType) -> u32 {
    let [rf, gf, bf, af] = default_color_for_type(ty).0;
    let c = |f: f32| (f.clamp(0.0, 1.0) * 255.0).round() as u32;
    c(rf) | (c(gf) << 8) | (c(bf) << 16) | (c(af) << 24)
}
