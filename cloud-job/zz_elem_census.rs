//! One line per mesh: model, id, ordinal, type, triangles, open edges (bit exact / 0.1 mm grid), volume, area, hash.
use ifc_lite_processing::{process, ProcessingRequest};
use std::collections::HashMap;
use std::hash::{Hash, Hasher};

fn main() {
    let models: Vec<String> = std::env::args().skip(1).collect();
    for path in &models {
        let Ok(bytes) = std::fs::read(path) else { eprintln!("UNREAD {path}"); continue };
        let result = process(&bytes, &ProcessingRequest::default(), &mut ());
        let mut ord: HashMap<u32, u32> = HashMap::new();
        for m in &result.meshes {
            let n = ord.entry(m.express_id).or_insert(0);
            let count = m.positions.len() / 3;
            let p = |i: u32| -> [f64; 3] { let i = i as usize * 3; [m.positions[i] as f64, m.positions[i + 1] as f64, m.positions[i + 2] as f64] };
            let tris: Vec<[u32; 3]> = m.indices.chunks_exact(3).filter(|t| t.iter().all(|&i| (i as usize) < count)).map(|t| [t[0], t[1], t[2]]).collect();
            let open = |grid: Option<f64>| -> i64 {
                let key = |i: u32| p(i).map(|v| match grid { Some(g) => (v / g).round() as i64, None => (v + 0.0).to_bits() as i64 });
                let mut e: HashMap<([i64; 3], [i64; 3]), i64> = HashMap::with_capacity(tris.len() * 2);
                for t in &tris { for k in 0..3 {
                    let (a, b) = (key(t[k]), key(t[(k + 1) % 3]));
                    if a < b { *e.entry((a, b)).or_default() += 1 } else if b < a { *e.entry((b, a)).or_default() -= 1 }
                } }
                e.values().map(|v| v.abs()).sum()
            };
            let o = tris.first().map_or([0.0; 3], |t| p(t[0]));
            let (mut vol, mut area) = (0.0, 0.0);
            for t in &tris {
                let [a, b, c] = t.map(|i| { let q = p(i); [q[0] - o[0], q[1] - o[1], q[2] - o[2]] });
                let x = |u: [f64; 3], v: [f64; 3]| [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
                let bc = x(b, c); vol += (a[0] * bc[0] + a[1] * bc[1] + a[2] * bc[2]) / 6.0;
                let s = x([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
                area += (s[0] * s[0] + s[1] * s[1] + s[2] * s[2]).sqrt() / 2.0;
            }
            let mut h = std::collections::hash_map::DefaultHasher::new();
            for v in m.positions.iter().chain(m.normals.iter()) { v.to_bits().hash(&mut h); }
            m.indices.hash(&mut h);
            for v in m.origin { v.to_bits().hash(&mut h); }
            println!("{}\t{}\t{}\t{}\t{}\t{}\t{}\t{:.9}\t{:.9}\t{:016x}", path.rsplit("tests/models/").next().unwrap_or(path), m.express_id, n, m.ifc_type, tris.len(), open(None), open(Some(1e-4)), vol, area, h.finish());
            *n += 1;
        }
        eprintln!("{path}: {} meshes", result.meshes.len());
    }
}
