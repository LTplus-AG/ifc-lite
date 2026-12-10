// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Pure STEP attribute, placement-transform, and GUID helpers for
//! [`super::unbounded_scan::UnboundedStreamScanner`].

use ifc_lite_core::parser::{read_step_number, skip_step_trivia, StepNumber};
use ifc_lite_core::{decode_ifc_string, IfcType};
use ifc_lite_geometry::placement::Axis2Placement;
use ifc_lite_processing::style::default_color_for_type;

pub(super) const REL_PROPS: u8 = 1;
pub(super) const REL_TYPES: u8 = 2;
pub(super) const REL_VOIDS: u8 = 3;
pub(super) const REL_MATERIALS: u8 = 4;
pub(super) const REL_STYLED_ITEM: u8 = 5;
pub(super) const REL_INDEXED_MAP: u8 = 6;
pub(super) const REL_AGGREGATES: u8 = 7;
pub(super) const REL_CONTAINED: u8 = 8;

pub(super) const SPATIAL_PROJECT: u8 = 1;
pub(super) const SPATIAL_SITE: u8 = 2;
pub(super) const SPATIAL_BUILDING: u8 = 3;
pub(super) const SPATIAL_STOREY: u8 = 4;
pub(super) const SPATIAL_FACILITY: u8 = 5;
pub(super) const SPATIAL_FACILITY_PART: u8 = 6;

pub(super) const IDENTITY_AFFINE: [f64; 12] = [
    1.0, 0.0, 0.0, 0.0,
    0.0, 1.0, 0.0, 0.0,
    0.0, 0.0, 1.0, 0.0,
];

#[inline]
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

/// Extract FNV-1a 64-bit hash of attribute 0 if it is a valid 22-char IFC GlobalId string.
pub(super) fn extract_guid_hash64(body: &[u8]) -> Option<u64> {
    let open = memchr::memchr(b'(', body)?;
    let mut i = open + 1;
    while i < body.len() && body[i].is_ascii_whitespace() {
        i += 1;
    }
    if body.get(i) != Some(&b'\'') {
        return None;
    }
    let start = i + 1;
    let end = start + 22;
    if end >= body.len() || body[end] != b'\'' {
        return None;
    }
    // Reject doubled-quote escape immediately after byte 22.
    if body.get(end + 1) == Some(&b'\'') {
        return None;
    }
    let slice = &body[start..end];
    if !slice.iter().all(|&b| is_guid_char(b)) {
        return None;
    }
    Some(fnv1a64(slice))
}

/// Locate the byte slice of top-level argument `slot` (0-based) inside a STEP record body `(a0, a1, ...)`.
pub(super) fn top_level_attr(body: &[u8], slot: usize) -> Option<&[u8]> {
    let open = memchr::memchr(b'(', body)?;
    let mut i = open + 1;
    let len = body.len();
    let mut cur_slot = 0usize;
    let mut depth = 0u32;
    let mut in_quote = false;
    let mut in_comment = false;
    let mut seg_start = i;

    while i < len {
        let b = body[i];
        if in_comment {
            if b == b'*' && body.get(i + 1) == Some(&b'/') {
                in_comment = false;
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if in_quote {
            if b == b'\'' {
                if body.get(i + 1) == Some(&b'\'') {
                    i += 2;
                    continue;
                }
                in_quote = false;
            }
            i += 1;
            continue;
        }
        if b == b'/' && body.get(i + 1) == Some(&b'*') {
            in_comment = true;
            i += 2;
            continue;
        }
        if b == b'\'' {
            in_quote = true;
            i += 1;
            continue;
        }
        if b == b'(' {
            depth += 1;
        } else if b == b')' {
            if depth == 0 {
                if cur_slot == slot {
                    return Some(trim_ascii(&body[seg_start..i]));
                }
                return None;
            }
            depth -= 1;
        } else if b == b',' && depth == 0 {
            if cur_slot == slot {
                return Some(trim_ascii(&body[seg_start..i]));
            }
            cur_slot += 1;
            seg_start = i + 1;
        }
        i += 1;
    }
    None
}

#[inline]
fn trim_ascii(mut s: &[u8]) -> &[u8] {
    while let Some(&first) = s.first() {
        if first.is_ascii_whitespace() { s = &s[1..]; } else { break; }
    }
    while let Some(&last) = s.last() {
        if last.is_ascii_whitespace() { s = &s[..s.len() - 1]; } else { break; }
    }
    s
}

#[inline]
pub(super) fn parse_single_ref(tok: &[u8]) -> Option<u32> {
    let t = trim_ascii(tok);
    if t.first() != Some(&b'#') || t.len() < 2 {
        return None;
    }
    let mut val: u64 = 0;
    let mut digits = 0usize;
    for &b in &t[1..] {
        if b.is_ascii_digit() {
            val = val.saturating_mul(10).saturating_add(u64::from(b - b'0'));
            digits += 1;
        } else {
            break;
        }
    }
    if digits == 0 || val == 0 {
        return None;
    }
    u32::try_from(val).ok()
}

pub(super) fn parse_ref_at(body: &[u8], slot: usize) -> Option<u32> {
    parse_single_ref(top_level_attr(body, slot)?)
}

/// Extract all `#id` references from a list attribute `(#1, #2, ...)` or single `#1`.
pub(super) fn parse_refs_in_slice(slice: &[u8], out: &mut Vec<u32>) {
    let mut i = 0;
    let len = slice.len();
    while i < len {
        let Some(rel) = memchr::memchr(b'#', &slice[i..]) else { break };
        i += rel + 1;
        let mut val: u64 = 0;
        let mut digits = 0usize;
        while i < len && slice[i].is_ascii_digit() {
            val = val.saturating_mul(10).saturating_add(u64::from(slice[i] - b'0'));
            digits += 1;
            i += 1;
        }
        if digits > 0 && val > 0 {
            if let Ok(id) = u32::try_from(val) {
                out.push(id);
            }
        }
    }
}

pub(super) fn parse_ref_list_at(body: &[u8], slot: usize, out: &mut Vec<u32>) {
    out.clear();
    if let Some(slice) = top_level_attr(body, slot) {
        parse_refs_in_slice(slice, out);
    }
}

/// Return true iff `upper` is a schema `IfcRoot` subtype (slot 0 is `GlobalId`).
#[inline]
pub(super) fn is_ifc_root_type(upper: &str) -> bool {
    IfcType::from_str(upper).is_subtype_of(IfcType::IfcRoot)
}

/// Extract, apostrophe-unescape, and STEP-decode a single-quoted string at `slot`
/// (bounded to 256 UTF-8 bytes on a valid character boundary).
pub(super) fn parse_step_string_at(body: &[u8], slot: usize) -> Option<String> {
    let tok = top_level_attr(body, slot)?;
    let inner = tok.strip_prefix(b"'")?.strip_suffix(b"'")?;
    let mut raw = Vec::with_capacity(inner.len().min(2048));
    let mut i = 0;
    while i < inner.len() && raw.len() < 2048 {
        let b = inner[i];
        if b == b'\'' && inner.get(i + 1) == Some(&b'\'') {
            raw.push(b'\'');
            i += 2;
        } else {
            raw.push(b);
            i += 1;
        }
    }
    let unescaped = String::from_utf8_lossy(&raw);
    let decoded = decode_ifc_string(&unescaped);
    let mut end = decoded.len().min(256);
    while end > 0 && !decoded.is_char_boundary(end) {
        end -= 1;
    }
    Some(decoded[..end].to_owned())
}

#[inline(always)]
fn step_coord(bytes: &[u8], i: usize) -> Option<(f64, usize)> {
    let start = skip_step_trivia(bytes, i)?;
    let (number, len) = read_step_number(&bytes[start..])?;
    let val = match number {
        StepNumber::Integer(v) => v as f64,
        StepNumber::Real(v) => v,
        StepNumber::Unrepresentable(_) => return None,
    };
    val.is_finite().then_some((val, skip_step_trivia(bytes, start + len)?))
}

/// Parse an optional numeric `f64` attribute at `slot` using the canonical STEP
/// number reader (returns `None` for `$`, malformed, or non-finite values).
pub(super) fn parse_f64_at(body: &[u8], slot: usize) -> Option<f64> {
    let tok = top_level_attr(body, slot)?;
    if tok.is_empty() || tok == b"$" || tok == b"*" { return None; }
    let (val, end) = step_coord(tok, 0)?;
    (end == tok.len()).then_some(val)
}

/// Parse `((x,y[,z]))` under the canonical coordinate-leaf rule: exactly 2 or 3
/// finite STEP numbers (2D promotes to `z = 0.0`), rejecting extra components,
/// non-finite values, or trailing attributes.
pub(super) fn parse_vec3_body(body: &[u8]) -> Option<[f64; 3]> {
    let mut i = skip_step_trivia(body, 0)?;
    if *body.get(i)? != b'(' { return None; }
    i = skip_step_trivia(body, i + 1)?;
    if *body.get(i)? != b'(' { return None; }
    let (x, i) = step_coord(body, i + 1)?;
    if *body.get(i)? != b',' { return None; }
    let (y, i) = step_coord(body, i + 1)?;
    let (z, i) = match *body.get(i)? {
        b')' => (0.0, i),
        b',' => step_coord(body, i + 1)?,
        _ => return None,
    };
    if *body.get(i)? != b')' { return None; }
    let i = skip_step_trivia(body, i + 1)?;
    if *body.get(i)? != b')' { return None; }
    let i = skip_step_trivia(body, i + 1)?;
    matches!(body.get(i), None | Some(b';')).then_some([x, y, z])
}

/// Build an orthonormal 3x4 affine matrix (row-major) via the canonical
/// [`Axis2Placement::matrix`] frame.
pub(super) fn build_axis2_affine(
    origin: [f64; 3],
    axis: Option<[f64; 3]>,
    ref_dir: Option<[f64; 3]>,
) -> [f64; 12] {
    let m = Axis2Placement { location: origin, axis, ref_direction: ref_dir, planar: false }.matrix();
    [
        m[(0, 0)], m[(0, 1)], m[(0, 2)], m[(0, 3)],
        m[(1, 0)], m[(1, 1)], m[(1, 2)], m[(1, 3)],
        m[(2, 0)], m[(2, 1)], m[(2, 2)], m[(2, 3)],
    ]
}

#[inline]
pub(super) fn compose_affine(p: &[f64; 12], l: &[f64; 12]) -> [f64; 12] {
    let mut out = [0.0f64; 12];
    for r in 0..3 {
        let pr = r * 4;
        for c in 0..3 {
            out[pr + c] = p[pr] * l[c] + p[pr + 1] * l[4 + c] + p[pr + 2] * l[8 + c];
        }
        out[pr + 3] = p[pr] * l[3] + p[pr + 1] * l[7] + p[pr + 2] * l[11] + p[pr + 3];
    }
    out
}

#[inline]
pub(super) fn rel_kind(upper: &str) -> u8 {
    match upper {
        "IFCRELDEFINESBYPROPERTIES" => REL_PROPS,
        "IFCRELDEFINESBYTYPE" => REL_TYPES,
        "IFCRELVOIDSELEMENT" => REL_VOIDS,
        "IFCRELASSOCIATESMATERIAL" => REL_MATERIALS,
        "IFCSTYLEDITEM" => REL_STYLED_ITEM,
        "IFCINDEXEDCOLOURMAP" | "IFCINDEXEDTEXTUREMAP" => REL_INDEXED_MAP,
        "IFCRELAGGREGATES" => REL_AGGREGATES,
        "IFCRELCONTAINEDINSPATIALSTRUCTURE" => REL_CONTAINED,
        _ => 0,
    }
}

/// Return the streaming relationship kind for list-bearing relationships whose
/// member lists are parsed incrementally across chunk boundaries.
#[inline]
pub(super) fn stream_rel_kind(upper: &str) -> u8 {
    match upper {
        "IFCRELDEFINESBYPROPERTIES" => REL_PROPS,
        "IFCRELDEFINESBYTYPE" => REL_TYPES,
        "IFCRELASSOCIATESMATERIAL" => REL_MATERIALS,
        "IFCRELAGGREGATES" => REL_AGGREGATES,
        "IFCRELCONTAINEDINSPATIALSTRUCTURE" => REL_CONTAINED,
        _ => 0,
    }
}

/// Body capture cap by IFC entity type. Returns `0` for giant mesh-vertex/face
/// records so the scanner blasts past multi-hundred-MB arrays without buffering.
#[inline]
pub(super) fn body_cap_for_type(upper: &str) -> usize {
    match upper {
        "IFCRELCONTAINEDINSPATIALSTRUCTURE"
        | "IFCRELDEFINESBYPROPERTIES"
        | "IFCRELDEFINESBYTYPE"
        | "IFCRELASSOCIATESMATERIAL"
        | "IFCRELAGGREGATES" => 128,
        "IFCRELVOIDSELEMENT"
        | "IFCSTYLEDITEM"
        | "IFCINDEXEDCOLOURMAP"
        | "IFCINDEXEDTEXTUREMAP" => 4096,
        "IFCCARTESIANPOINTLIST3D"
        | "IFCCARTESIANPOINTLIST2D"
        | "IFCTRIANGULATEDFACESET"
        | "IFCPOLYGONALFACESET"
        | "IFCPOLYLOOP"
        | "IFCFACE"
        | "IFCFACEOUTERBOUND"
        | "IFCFACEBOUND"
        | "IFCCLOSEDSHELL"
        | "IFCOPENSHELL"
        | "IFCFACETEDBREP"
        | "IFCTEXTUREVERTEXLIST"
        | "IFCINDEXEDPOLYGONALFACE"
        | "IFCINDEXEDPOLYGONALFACEWITHVOIDS"
        | "IFCBSPLINESURFACEWITHKNOTS"
        | "IFCBSPLINECURVEWITHKNOTS" => 0,
        "IFCCARTESIANPOINT" | "IFCDIRECTION" => 128,
        _ => 16_384,
    }
}

#[inline]
pub(super) fn default_rgba8_for_type(upper: &str) -> u32 {
    let [rf, gf, bf, af] = default_color_for_type(IfcType::from_str(upper)).0;
    let r = (rf.clamp(0.0, 1.0) * 255.0).round() as u32;
    let g = (gf.clamp(0.0, 1.0) * 255.0).round() as u32;
    let b = (bf.clamp(0.0, 1.0) * 255.0).round() as u32;
    let a = (af.clamp(0.0, 1.0) * 255.0).round() as u32;
    r | (g << 8) | (b << 16) | (a << 24)
}

#[inline]
pub(super) fn spatial_node_kind(upper: &str) -> u8 {
    match upper {
        "IFCPROJECT" => SPATIAL_PROJECT,
        "IFCSITE" => SPATIAL_SITE,
        "IFCBUILDING" => SPATIAL_BUILDING,
        "IFCBUILDINGSTOREY" => SPATIAL_STOREY,
        "IFCFACILITY" | "IFCBRIDGE" | "IFCROAD" | "IFCRAILWAY" | "IFCMARINEFACILITY" => SPATIAL_FACILITY,
        "IFCFACILITYPART" | "IFCBRIDGEPART" | "IFCROADPART" | "IFCRAILWAYPART" | "IFCMARINEPART" => SPATIAL_FACILITY_PART,
        _ => 0,
    }
}
