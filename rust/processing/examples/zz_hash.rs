//! temporary measurement, not for merging: a line per mesh, and the refusals and peak counts
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_processing::{process, ProcessingRequest};
fn fnv(h: &mut u64, b: &[u8]) { for x in b { *h ^= u64::from(*x); *h = h.wrapping_mul(0x100000001b3); } }
fn volume(p: &[f32], idx: &[u32]) -> f64 {
    let at = |i: u32| { let i = i as usize * 3; [f64::from(p[i] - p[0]), f64::from(p[i + 1] - p[1]), f64::from(p[i + 2] - p[2])] };
    idx.chunks_exact(3).map(|t| { let (a, b, c) = (at(t[0]), at(t[1]), at(t[2]));
        a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]) }).sum::<f64>() / 6.0
}
fn main() {
    for path in std::env::args().skip(1) {
        let bytes = std::fs::read(&path).unwrap();
        let t = std::time::Instant::now();
        let r = process(&bytes, &ProcessingRequest::full_pass(), &mut ());
        let dt = t.elapsed().as_millis();
        let mut lines: Vec<String> = r.meshes.iter().map(|m| {
            let mut h = 0xcbf29ce484222325;
            for v in m.positions.iter().chain(&m.normals) { fnv(&mut h, &v.to_bits().to_le_bytes()); }
            for v in &m.indices { fnv(&mut h, &v.to_le_bytes()); }
            fnv(&mut h, &serde_json::to_vec(m).unwrap());
            let open = EdgeLedger::build_raw(&m.positions, &m.indices, VertexKey::Bits, Degenerate::SkipEdge).undirected_defects();
            let vol = if m.positions.is_empty() { 0.0 } else { volume(&m.positions, &m.indices) };
            format!("ZZM {path} #{} {} tris {} volume {vol:.6} open {open} {h:016x}", m.express_id, m.ifc_type, m.indices.len() / 3)
        }).collect();
        lines.sort_unstable();
        for l in &lines { println!("{l}"); }
        println!("ZZT {path} {dt}ms");
        ifc_lite_geometry::kernel::zz::report(&path);
        ifc_lite_geometry::kernel::zz::fails(&path);
        ifc_lite_geometry::kernel::zz::jobs(&path);
    }
}
