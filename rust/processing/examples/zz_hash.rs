//! temporary measurement, not for merging: one hash over every mesh, and the peak work counts
use ifc_lite_processing::{process, ProcessingRequest};
fn fnv(h: &mut u64, b: &[u8]) { for x in b { *h ^= u64::from(*x); *h = h.wrapping_mul(0x100000001b3); } }
fn main() {
    for path in std::env::args().skip(1) {
        let bytes = std::fs::read(&path).unwrap();
        let t = std::time::Instant::now();
        let r = process(&bytes, &ProcessingRequest::full_pass(), &mut ());
        let dt = t.elapsed().as_millis();
        let mut hs: Vec<u64> = r.meshes.iter().map(|m| {
            let mut h = 0xcbf29ce484222325;
            for v in &m.positions { fnv(&mut h, &v.to_bits().to_le_bytes()); }
            for v in &m.normals { fnv(&mut h, &v.to_bits().to_le_bytes()); }
            for v in &m.indices { fnv(&mut h, &v.to_le_bytes()); }
            fnv(&mut h, &serde_json::to_vec(m).unwrap());
            h
        }).collect();
        hs.sort_unstable();
        let mut h = 0xcbf29ce484222325;
        for x in &hs { fnv(&mut h, &x.to_le_bytes()); }
        let tris: usize = r.meshes.iter().map(|m| m.indices.len() / 3).sum();
        println!("ZZH {path} {} {tris} {h:016x}", r.meshes.len());
        println!("ZZT {path} {dt}ms");
        ifc_lite_geometry::kernel::zz::report(&path);
    }
}
