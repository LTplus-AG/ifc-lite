// SPDX-License-Identifier: MPL-2.0
//! A reader for the WKB the GeoParquet footprint column writes, shared by
//! the export crate's unit tests and `tests/geoparquet_footprints.rs`.

/// One polygon: exterior ring first, then holes, each closed.
pub type Polygon = Vec<Vec<[f64; 2]>>;

/// Parse ISO WKB (little endian, 2D Polygon / MultiPolygon).
pub fn parse_wkb(b: &[u8]) -> Vec<Polygon> {
    let mut at = 0;
    let u32_next = |at: &mut usize| {
        let v = u32::from_le_bytes(b[*at..*at + 4].try_into().unwrap());
        *at += 4;
        v
    };
    let header = |at: &mut usize| {
        assert_eq!(b[*at], 1, "little endian");
        *at += 1;
        (u32_next(at), u32_next(at))
    };
    let polygon = |at: &mut usize, rings: u32| -> Polygon {
        (0..rings)
            .map(|_| {
                let n = u32::from_le_bytes(b[*at..*at + 4].try_into().unwrap());
                *at += 4;
                let ring: Vec<[f64; 2]> = (0..n)
                    .map(|_| {
                        let f = |k: usize| f64::from_le_bytes(b[k..k + 8].try_into().unwrap());
                        let p = [f(*at), f(*at + 8)];
                        *at += 16;
                        p
                    })
                    .collect();
                assert!(
                    ring.len() >= 4 && ring.first() == ring.last(),
                    "unclosed ring {ring:?}"
                );
                ring
            })
            .collect()
    };
    let (kind, count) = header(&mut at);
    let polys = match kind {
        3 => vec![polygon(&mut at, count)],
        6 => (0..count)
            .map(|_| {
                let (k, rings) = header(&mut at);
                assert_eq!(k, 3, "MultiPolygon member is a Polygon");
                polygon(&mut at, rings)
            })
            .collect(),
        other => panic!("WKB type {other}"),
    };
    assert_eq!(at, b.len(), "no trailing bytes");
    polys
}
