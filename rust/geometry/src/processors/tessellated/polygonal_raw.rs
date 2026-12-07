// SPDX-License-Identifier: MPL-2.0

//! Fast raw-byte parser for plain `IfcIndexedPolygonalFace((i1, i2, ...))` records.
//! Returns `None` for `IfcIndexedPolygonalFaceWithVoids`, comments, or unexpected
//! syntax so the caller falls back to full `EntityDecoder::decode_by_id`.

#[inline]
fn skip_ws(mut s: &[u8]) -> &[u8] {
    while s.first().is_some_and(u8::is_ascii_whitespace) {
        s = &s[1..];
    }
    s
}

/// Parse a plain `IfcIndexedPolygonalFace((i1, i2, ...))` record directly from
/// its raw STEP slice, applying the shared `PnIndex` remap rule.
#[inline(never)]
pub(super) fn try_parse_raw_indexed_polygonal_face(
    raw: &[u8],
    pn_index: Option<&[u32]>,
) -> Option<Vec<u32>> {
    let eq = raw.iter().position(|&b| b == b'=')?;
    let prefix = skip_ws(&raw[..eq]);
    let id_tail = prefix.strip_prefix(b"#")?;
    let id_len = id_tail.iter().position(|b| !b.is_ascii_digit()).unwrap_or(id_tail.len());
    if id_len == 0 || !skip_ws(&id_tail[id_len..]).is_empty() {
        return None;
    }
    let mut id_val = 0u32;
    for &b in &id_tail[..id_len] {
        id_val = id_val.checked_mul(10)?.checked_add((b - b'0') as u32)?;
    }
    let _ = id_val;
    const KW: &[u8] = b"IFCINDEXEDPOLYGONALFACE";
    let rest = skip_ws(&raw[eq + 1..]);
    if rest.len() <= KW.len() || !rest[..KW.len()].eq_ignore_ascii_case(KW) {
        return None;
    }
    let rest = skip_ws(&rest[KW.len()..]);
    if rest.first() != Some(&b'(') {
        return None;
    }
    let rest = skip_ws(&rest[1..]);
    if rest.first() != Some(&b'(') {
        return None;
    }
    let (bytes, mut out, mut i) = (&rest[1..], Vec::with_capacity(4), 0);
    loop {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let (start, mut val) = (i, 0u64);
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            val = val.checked_mul(10)?.checked_add((bytes[i] - b'0') as u64)?;
            i += 1;
        }
        if i == start || val == 0 || val >= u32::MAX as u64 {
            return None;
        }
        let remapped = super::super::indices::through_pn_index((val as u32) - 1, pn_index);
        out.push(remapped.checked_add(1).unwrap_or(0));
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        match bytes.get(i) {
            Some(b',') => i += 1,
            Some(b')') => {
                let tail = skip_ws(&bytes[i + 1..]);
                let after = skip_ws(tail.strip_prefix(b")")?);
                return (after.is_empty()
                    || (after[0] == b';' && skip_ws(&after[1..]).is_empty()))
                .then_some(out);
            }
            _ => return None,
        }
    }
}

#[cfg(test)]
#[path = "polygonal_raw_tests.rs"]
mod tests;
