// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Bounded, lossless XY admission for OGC WKB Polygon/MultiPolygon.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Footprint {
    /// Polygons, each containing the exterior followed by interior closed rings.
    pub polygons: Vec<Vec<Vec<[f64; 2]>>>,
}
struct Reader<'a> {
    bytes: &'a [u8],
    cursor: usize,
    remaining: usize,
}
impl Reader<'_> {
    fn take<const N: usize>(&mut self) -> Result<[u8; N], String> {
        let end = self.cursor.checked_add(N).ok_or("WKB offset overflow")?;
        let value = self.bytes.get(self.cursor..end).ok_or("truncated WKB")?;
        self.cursor = end;
        value.try_into().map_err(|_| "truncated WKB".into())
    }
    fn word(&mut self, little: bool) -> Result<u32, String> {
        let b = self.take()?;
        Ok(if little { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) })
    }
    fn header(&mut self) -> Result<(bool, u32), String> {
        let little = match self.take::<1>()?[0] {
            0 => false, 1 => true, _ => return Err("invalid WKB byte order".into()),
        };
        Ok((little, self.word(little)?))
    }
    fn count(&mut self, little: bool, minimum_bytes: usize) -> Result<usize, String> {
        let n = self.word(little)? as usize;
        if n == 0 || n > self.remaining || n > (self.bytes.len() - self.cursor) / minimum_bytes {
            return Err("WKB count exceeds vertex/byte budget or is empty".into());
        }
        Ok(n)
    }
    fn polygon(&mut self, little: bool) -> Result<Vec<Vec<[f64; 2]>>, String> {
        let rings = self.count(little, 4)?;
        let mut output = Vec::with_capacity(rings);
        for _ in 0..rings {
            let count = self.count(little, 16)?;
            if count < 4 { return Err("WKB closed ring needs at least four points".into()); }
            self.remaining -= count;
            let mut ring = Vec::with_capacity(count);
            for _ in 0..count {
                let mut point = [0.0; 2];
                for value in &mut point {
                    let b = self.take()?;
                    *value = if little { f64::from_le_bytes(b) } else { f64::from_be_bytes(b) };
                }
                if !point.iter().all(|v| v.is_finite()) || point[0].abs() > 180.0 || point[1].abs() > 90.0 {
                    return Err("WKB coordinate outside finite CRS84 XY".into());
                }
                ring.push(point);
            }
            if ring.first() != ring.last() { return Err("WKB ring is not closed".into()); }
            // Preserve dateline footprints but refuse ambiguous planar tessellation later.
            output.push(ring);
        }
        Ok(output)
    }
}
/// Only 2D OGC types 3 and 6 are accepted; EWKB/SRID/Z/M never silently lose axes.
pub fn decode_wkb_footprint(bytes: &[u8], max_vertices: usize) -> Result<Footprint, String> {
    if bytes.len() > 16 * 1024 * 1024 { return Err("WKB byte cap exceeded".into()); }
    let mut reader = Reader { bytes, cursor: 0, remaining: max_vertices.min(1_000_000) };
    let (little, kind) = reader.header()?;
    let polygons = match kind {
        3 => vec![reader.polygon(little)?],
        6 => {
            let count = reader.count(little, 9)?;
            let mut polygons = Vec::with_capacity(count);
            for _ in 0..count {
                let (little, kind) = reader.header()?;
                if kind != 3 { return Err("MultiPolygon member is not Polygon".into()); }
                polygons.push(reader.polygon(little)?);
            }
            polygons
        }
        _ => return Err("only 2D WKB Polygon/MultiPolygon are supported".into()),
    };
    if reader.cursor != bytes.len() { return Err("trailing WKB bytes".into()); }
    Ok(Footprint { polygons })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn polygon(little: bool, rings: &[Vec<[f64; 2]>]) -> Vec<u8> {
        let mut bytes = vec![u8::from(little)];
        let word = |n: u32| if little { n.to_le_bytes() } else { n.to_be_bytes() };
        bytes.extend(word(3)); bytes.extend(word(rings.len() as u32));
        for ring in rings {
            bytes.extend(word(ring.len() as u32));
            for p in ring { for n in p { bytes.extend(if little { n.to_le_bytes() } else { n.to_be_bytes() }); } }
        }
        bytes
    }
    #[test]
    fn bounded_wkb_preserves_holes_multipart_endianness_and_refuses_truncation() {
        // P1 invariant: exact source ring topology/coordinates survive admission.
        let outer = vec![[0.,0.],[4.,0.],[4.,4.],[0.,4.],[0.,0.]];
        let hole = vec![[1.,1.],[1.,2.],[2.,2.],[2.,1.],[1.,1.]];
        let a = polygon(false, &[outer.clone(),hole.clone()]);
        let b = polygon(true, std::slice::from_ref(&outer));
        let mut multi = vec![1]; multi.extend(6u32.to_le_bytes()); multi.extend(2u32.to_le_bytes());
        multi.extend(&a); multi.extend(&b);
        let decoded = decode_wkb_footprint(&multi, 15).unwrap();
        assert_eq!(decoded.polygons, vec![vec![outer.clone(),hole],vec![outer]]);
        assert!(decode_wkb_footprint(&multi, 14).is_err());
        for length in 0..multi.len() { assert!(decode_wkb_footprint(&multi[..length], 15).is_err()); }
        multi.push(0); assert!(decode_wkb_footprint(&multi, 15).is_err());
    }
    #[test]
    fn wkb_refuses_unclosed_and_nonfinite_or_extra_axis_inputs() {
        let mut ring = vec![[0.,0.],[1.,0.],[1.,1.],[0.,0.]];
        ring[3] = [0.,1.]; assert!(decode_wkb_footprint(&polygon(true,&[ring.clone()]), 4).is_err());
        ring[3] = [0.,0.]; ring[1][0] = f64::NAN;
        assert!(decode_wkb_footprint(&polygon(true,&[ring]), 4).is_err());
        let mut bytes = vec![1]; bytes.extend(1003u32.to_le_bytes());
        assert!(decode_wkb_footprint(&bytes,100).is_err());
    }
}
