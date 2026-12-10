// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Pure STEP attribute, placement-transform, and GUID helpers for
//! [`super::UnboundedStreamScanner`].

use ifc_lite_core::parser::{is_step_space, skip_step_trivia, step_numeric_literal_len};
use ifc_lite_core::{decode_ifc_string, IfcType};
use ifc_lite_processing::style::default_color_for_type;

pub(super) const REL_PROPS: u8 = 1;
pub(super) const REL_TYPES: u8 = 2;
pub(super) const REL_VOIDS: u8 = 3;
pub(super) const REL_MATERIALS: u8 = 4;
pub(super) const REL_STYLED_ITEM: u8 = 5;
pub(super) const REL_INDEXED_MAP: u8 = 6;
pub(super) const REL_AGGREGATES: u8 = 7;
pub(super) const REL_CONTAINED: u8 = 8;
pub(super) const REL_INDEXED_TEXTURE_MAP: u8 = 9;

pub const SPATIAL_PROJECT: u8 = 1;
pub const SPATIAL_SITE: u8 = 2;
pub const SPATIAL_BUILDING: u8 = 3;
pub const SPATIAL_STOREY: u8 = 4;
pub const SPATIAL_FACILITY: u8 = 5;
pub const SPATIAL_FACILITY_PART: u8 = 6;

pub(super) const IDENTITY_AFFINE: [f64; 12] = [
    1.0, 0.0, 0.0, 0.0,
    0.0, 1.0, 0.0, 0.0,
    0.0, 0.0, 1.0, 0.0,
];

/// Outcome of reading an optional `#id` attribute: distinguishes explicit `$`/`*`
/// absence from a refused/overflowing/malformed reference token.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub(super) enum RefAttr {
    Absent,
    Valid(u32),
    Refused,
}

#[inline(never)]
pub(super) fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x00000100000001B3);
    }
    h
}

#[inline]
fn is_guid_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

#[inline(never)]
pub(super) fn find_byte(s: &[u8], b: u8) -> Option<usize> {
    memchr::memchr(b, s)
}

/// Extract FNV-1a 64-bit hash of attribute 0 if it is a valid 22-char IFC GlobalId string.
#[inline(never)]
pub(super) fn extract_guid_hash64(body: &[u8]) -> Option<u64> {
    let open = find_byte(body, b'(')?;
    let i = skip_step_trivia(body, open + 1)?;
    if body.get(i) != Some(&b'\'') { return None; }
    let start = i + 1;
    let end = start + 22;
    if end >= body.len() || body[end] != b'\'' { return None; }
    if body.get(end + 1) == Some(&b'\'') { return None; }
    let slice = &body[start..end];
    if !slice.iter().all(|&b| is_guid_char(b)) { return None; }
    Some(fnv1a64(slice))
}

/// Strip leading and trailing STEP whitespace and `/* ... */` comments without
/// touching comment-like markers inside single-quoted STEP strings.
#[inline(never)]
pub(super) fn trim_step_trivia(s: &[u8]) -> &[u8] {
    let Some(start) = skip_step_trivia(s, 0) else { return &[]; };
    let (mut i, mut end, mut in_quote, mut in_comment) = (start, start, false, false);
    while i < s.len() {
        let b = s[i];
        if in_comment {
            if b == b'*' && s.get(i + 1) == Some(&b'/') { in_comment = false; i += 2; }
            else { i += 1; }
            continue;
        }
        if in_quote {
            if b == b'\'' {
                if s.get(i + 1) == Some(&b'\'') { i += 2; end = i; continue; }
                in_quote = false;
            }
            i += 1; end = i; continue;
        }
        if b == b'/' && s.get(i + 1) == Some(&b'*') { in_comment = true; i += 2; continue; }
        if b == b'\'' { in_quote = true; i += 1; end = i; continue; }
        i += 1;
        if !is_step_space(b) { end = i; }
    }
    &s[start..end]
}

/// Locate the trimmed byte slice of top-level argument `slot` (0-based) inside `(a0, a1, ...)`.
#[inline(never)]
pub(super) fn top_level_attr(body: &[u8], slot: usize) -> Option<&[u8]> {
    let open = find_byte(body, b'(')?;
    let (mut i, len) = (open + 1, body.len());
    let (mut cur_slot, mut depth, mut in_quote, mut in_comment, mut seg_start) = (0usize, 0u32, false, false, i);
    while i < len {
        let b = body[i];
        if in_comment {
            if b == b'*' && body.get(i + 1) == Some(&b'/') { in_comment = false; i += 2; }
            else { i += 1; }
            continue;
        }
        if in_quote {
            if b == b'\'' {
                if body.get(i + 1) == Some(&b'\'') { i += 2; continue; }
                in_quote = false;
            }
            i += 1; continue;
        }
        if b == b'/' && body.get(i + 1) == Some(&b'*') { in_comment = true; i += 2; continue; }
        if b == b'\'' { in_quote = true; i += 1; continue; }
        if b == b'(' { depth += 1; }
        else if b == b')' {
            if depth == 0 {
                return (cur_slot == slot).then(|| trim_step_trivia(&body[seg_start..i]));
            }
            depth -= 1;
        } else if b == b',' && depth == 0 {
            if cur_slot == slot { return Some(trim_step_trivia(&body[seg_start..i])); }
            cur_slot += 1; seg_start = i + 1;
        }
        i += 1;
    }
    None
}

#[inline(never)]
pub(super) fn parse_opt_ref(tok: &[u8]) -> RefAttr {
    let t = trim_step_trivia(tok);
    if t.is_empty() || t == b"$" || t == b"*" { return RefAttr::Absent; }
    if t.first() != Some(&b'#') || t.len() < 2 { return RefAttr::Refused; }
    let mut val: u64 = 0;
    let mut digits = 0usize;
    for &b in &t[1..] {
        if !b.is_ascii_digit() { return RefAttr::Refused; }
        if digits < 12 { val = val.saturating_mul(10).saturating_add(u64::from(b - b'0')); }
        digits += 1;
    }
    if digits == 0 || digits > 10 || val == 0 { return RefAttr::Refused; }
    u32::try_from(val).map_or(RefAttr::Refused, RefAttr::Valid)
}

#[inline(never)]
pub(super) fn parse_opt_ref_at(body: &[u8], slot: usize) -> RefAttr {
    match top_level_attr(body, slot) {
        Some(tok) => parse_opt_ref(tok),
        None => RefAttr::Absent,
    }
}

#[inline(never)]
pub(super) fn parse_ref_at(body: &[u8], slot: usize) -> Option<u32> {
    match parse_opt_ref_at(body, slot) {
        RefAttr::Valid(id) => Some(id),
        _ => None,
    }
}

/// Extract all valid `u32` `#id` references from a list attribute `(#1, #2, ...)` or single `#1`,
/// skipping STEP `/* ... */` comments and `'...'` string literals.
#[inline(never)]
pub(super) fn parse_refs_in_slice(slice: &[u8], out: &mut Vec<u32>) {
    let (mut i, len) = (0usize, slice.len());
    while i < len {
        let Some(next) = skip_step_trivia(slice, i) else { break };
        i = next;
        if i >= len { break; }
        match slice[i] {
            b'\'' => {
                i += 1;
                while i < len {
                    if slice[i] == b'\'' {
                        i += 1;
                        if slice.get(i) == Some(&b'\'') { i += 1; continue; }
                        break;
                    }
                    i += 1;
                }
            }
            b'#' => {
                i += 1;
                let (mut val, mut digits) = (0u64, 0usize);
                while i < len && slice[i].is_ascii_digit() {
                    if digits < 12 { val = val.saturating_mul(10).saturating_add(u64::from(slice[i] - b'0')); }
                    digits += 1; i += 1;
                }
                if digits > 0 && digits <= 10 && val > 0 {
                    if let Ok(id) = u32::try_from(val) { out.push(id); }
                }
            }
            _ => { i += 1; }
        }
    }
}

#[inline(never)]
pub(super) fn parse_ref_list_at(body: &[u8], slot: usize, out: &mut Vec<u32>) {
    out.clear();
    if let Some(slice) = top_level_attr(body, slot) { parse_refs_in_slice(slice, out); }
}

/// Extract an unquoted ASCII slice at `slot` without allocating or STEP-decoding.
#[inline(never)]
pub(super) fn unquoted_attr_slice(body: &[u8], slot: usize) -> Option<&[u8]> {
    let tok = top_level_attr(body, slot)?;
    tok.strip_prefix(b"'")?.strip_suffix(b"'")
}

/// Trim any STEP escape sequence cut mid-token when string capture hit `MAX_REC_STRING_BYTES`,
/// closing any active `\X2\` / `\X4\` run with `\X0\` so `decode_ifc_string` decodes a valid prefix.
#[inline(never)]
pub(super) fn close_truncated_step_string(body: &mut Vec<u8>, str_start: usize) {
    if str_start >= body.len() { return; }
    let (mut i, mut safe_end, mut hex_unit, mut hex_count) = (str_start, str_start, 0usize, 0usize);
    let len = body.len();
    while i < len {
        if hex_unit != 0 {
            if body[i..].starts_with(b"\\X0\\") { hex_unit = 0; i += 4; safe_end = i; continue; }
            if body[i] == b'\\' { break; }
            if body[i].is_ascii_hexdigit() {
                hex_count += 1; i += 1;
                if hex_count % hex_unit == 0 { safe_end = i; }
            } else { i += 1; }
            continue;
        }
        match body[i] {
            b'\'' if body.get(i + 1) == Some(&b'\'') => { i += 2; safe_end = i; }
            b'\'' => break,
            b'\\' => match body.get(i + 1) {
                Some(b'\\') => { i += 2; safe_end = i; }
                Some(b'S') if body.get(i + 2) == Some(&b'\\') && i + 3 < len => { i += 4; safe_end = i; }
                Some(b'P') if body.get(i + 3) == Some(&b'\\') => { i += 4; safe_end = i; }
                Some(b'X') => match body.get(i + 2) {
                    Some(b'\\') if i + 4 < len => { i += 5; safe_end = i; }
                    Some(b'2') if body.get(i + 3) == Some(&b'\\') => { hex_unit = 4; hex_count = 0; i += 4; safe_end = i; }
                    Some(b'4') if body.get(i + 3) == Some(&b'\\') => { hex_unit = 8; hex_count = 0; i += 4; safe_end = i; }
                    Some(b'0') if body.get(i + 3) == Some(&b'\\') => { i += 4; safe_end = i; }
                    _ => break,
                },
                _ => break,
            },
            _ => { i += 1; safe_end = i; }
        }
    }
    body.truncate(safe_end);
    if hex_unit != 0 { body.extend_from_slice(b"\\X0\\"); }
}

/// Extract, apostrophe-unescape, and STEP-decode a single-quoted string at `slot`
/// (bounded to 256 UTF-8 bytes on a valid character boundary).
#[inline(never)]
pub(super) fn parse_step_string_at(body: &[u8], slot: usize) -> Option<String> {
    let tok = top_level_attr(body, slot)?;
    let inner = tok.strip_prefix(b"'")?.strip_suffix(b"'")?;
    let mut raw = Vec::with_capacity(inner.len().min(2064));
    let mut i = 0;
    while i < inner.len() && raw.len() < 2064 {
        let b = inner[i];
        if b == b'\'' && inner.get(i + 1) == Some(&b'\'') { raw.push(b'\''); i += 2; }
        else { raw.push(b); i += 1; }
    }
    let unescaped = String::from_utf8_lossy(&raw);
    let decoded = decode_ifc_string(&unescaped);
    let mut end = decoded.len().min(256);
    while end > 0 && !decoded.is_char_boundary(end) { end -= 1; }
    Some(decoded[..end].to_owned())
}

#[inline(never)]
fn step_coord(bytes: &[u8], i: usize) -> Option<(f64, usize)> {
    let start = skip_step_trivia(bytes, i)?;
    let len = step_numeric_literal_len(&bytes[start..])?;
    let val: f64 = core::str::from_utf8(&bytes[start..start + len]).ok()?.parse().ok()?;
    val.is_finite().then_some((val, skip_step_trivia(bytes, start + len)?))
}

/// Parse an optional numeric `f64` attribute at `slot` using the canonical STEP number grammar.
#[inline(never)]
pub(super) fn parse_f64_at(body: &[u8], slot: usize) -> Option<f64> {
    let tok = top_level_attr(body, slot)?;
    if tok.is_empty() || tok == b"$" || tok == b"*" { return None; }
    let (val, end) = step_coord(tok, 0)?;
    (end == tok.len()).then_some(val)
}

/// Parse `((x,y[,z]))` under the canonical coordinate-leaf rule: 2 or 3 finite STEP numbers.
#[inline(never)]
pub(super) fn parse_vec3_body(body: &[u8]) -> Option<[f64; 3]> {
    let mut i = 0;
    for _ in 0..2 {
        i = skip_step_trivia(body, i)?;
        if *body.get(i)? != b'(' { return None; }
        i += 1;
    }
    let mut out = [0.0f64; 3];
    for (k, slot) in out.iter_mut().enumerate() {
        let (v, next) = step_coord(body, i)?;
        *slot = v;
        i = next;
        match *body.get(i)? {
            b',' if k < 2 => { i += 1; }
            b')' if k >= 1 => { i += 1; break; }
            _ => return None,
        }
    }
    i = skip_step_trivia(body, i)?;
    if *body.get(i)? != b')' { return None; }
    i = skip_step_trivia(body, i + 1)?;
    matches!(body.get(i), None | Some(b';')).then_some(out)
}

#[inline(never)]
pub(super) fn rel_kind(ty: &IfcType) -> u8 {
    match ty {
        IfcType::IfcRelDefinesByProperties => REL_PROPS,
        IfcType::IfcRelDefinesByType => REL_TYPES,
        IfcType::IfcRelVoidsElement => REL_VOIDS,
        IfcType::IfcRelAssociatesMaterial => REL_MATERIALS,
        IfcType::IfcStyledItem => REL_STYLED_ITEM,
        IfcType::IfcIndexedColourMap => REL_INDEXED_MAP,
        IfcType::IfcIndexedTextureMap
        | IfcType::IfcIndexedTriangleTextureMap
        | IfcType::IfcIndexedPolygonalTextureMap => REL_INDEXED_TEXTURE_MAP,
        IfcType::IfcRelAggregates => REL_AGGREGATES,
        IfcType::IfcRelContainedInSpatialStructure => REL_CONTAINED,
        _ => 0,
    }
}

#[inline]
pub(super) fn stream_rel_kind(ty: &IfcType) -> u8 {
    match rel_kind(ty) {
        rk @ (REL_PROPS | REL_TYPES | REL_MATERIALS | REL_AGGREGATES | REL_CONTAINED) => rk,
        _ => 0,
    }
}

#[inline(never)]
pub(super) fn body_cap_for_type(ty: &IfcType) -> usize {
    match rel_kind(ty) {
        REL_PROPS | REL_TYPES | REL_MATERIALS | REL_AGGREGATES | REL_CONTAINED => return 128,
        REL_VOIDS | REL_STYLED_ITEM | REL_INDEXED_MAP | REL_INDEXED_TEXTURE_MAP => return 4096,
        _ => {}
    }
    match ty {
        IfcType::IfcCartesianPointList3D | IfcType::IfcCartesianPointList2D
        | IfcType::IfcTriangulatedFaceSet | IfcType::IfcPolygonalFaceSet | IfcType::IfcPolyLoop
        | IfcType::IfcFace | IfcType::IfcFaceOuterBound | IfcType::IfcFaceBound
        | IfcType::IfcClosedShell | IfcType::IfcOpenShell | IfcType::IfcFacetedBrep
        | IfcType::IfcTextureVertexList | IfcType::IfcIndexedPolygonalFace
        | IfcType::IfcIndexedPolygonalFaceWithVoids | IfcType::IfcBSplineSurfaceWithKnots
        | IfcType::IfcBSplineCurveWithKnots => 0,
        IfcType::IfcCartesianPoint | IfcType::IfcDirection => 128,
        _ => 16_384,
    }
}

#[inline(never)]
pub(super) fn default_rgba8_for_type(ty: &IfcType) -> u32 {
    let [rf, gf, bf, af] = default_color_for_type(ty.clone()).0;
    let r = (rf.clamp(0.0, 1.0) * 255.0).round() as u32;
    let g = (gf.clamp(0.0, 1.0) * 255.0).round() as u32;
    let b = (bf.clamp(0.0, 1.0) * 255.0).round() as u32;
    let a = (af.clamp(0.0, 1.0) * 255.0).round() as u32;
    r | (g << 8) | (b << 16) | (a << 24)
}

#[inline(never)]
pub(super) fn spatial_node_kind(ty: &IfcType) -> u8 {
    match ty {
        IfcType::IfcProject => SPATIAL_PROJECT,
        IfcType::IfcSite => SPATIAL_SITE,
        IfcType::IfcBuilding => SPATIAL_BUILDING,
        IfcType::IfcBuildingStorey => SPATIAL_STOREY,
        IfcType::IfcFacility | IfcType::IfcBridge | IfcType::IfcRoad
        | IfcType::IfcRailway | IfcType::IfcMarineFacility => SPATIAL_FACILITY,
        IfcType::IfcFacilityPart | IfcType::IfcBridgePart | IfcType::IfcRoadPart
        | IfcType::IfcRailwayPart | IfcType::IfcMarinePart => SPATIAL_FACILITY_PART,
        _ => 0,
    }
}
