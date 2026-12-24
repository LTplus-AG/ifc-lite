// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Throwaway evidence tool: one model per process.
//! train_table table <model> <out>       mesh rows and section hashes
//! train_table rows <model> <section>    the section's rows as text
use ifc_lite_core::hash::{fnv1a64_extend, FNV64_OFFSET};
use ifc_lite_processing::data_model::{extract_data_model_with, DataModelEntities, DataModelOptions};
use ifc_lite_processing::{
    extract_symbolic_data, process, Features, MeshData, ProcessingRequest, ProcessingSink,
    QuickMetadataBootstrap,
};
use serde::Serialize;
use std::collections::HashMap;
use std::io::Write;
use std::panic::{catch_unwind, AssertUnwindSafe};

struct Fnv(u64);
impl Fnv {
    fn b(&mut self, b: &[u8]) { self.0 = fnv1a64_extend(self.0, b); }
    fn n(&mut self, n: usize) { self.b(&(n as u64).to_le_bytes()); }
    fn f32s(&mut self, v: &[f32]) { self.n(v.len()); for x in v { self.b(&x.to_bits().to_le_bytes()); } }
    fn f64s(&mut self, v: &[f64]) { self.n(v.len()); for x in v { self.b(&x.to_bits().to_le_bytes()); } }
    fn u32s(&mut self, v: &[u32]) { self.n(v.len()); for x in v { self.b(&x.to_le_bytes()); } }
}

/// (positions, indices, origin) and (everything the mesh carries).
fn hashes(m: &MeshData) -> (u64, u64) {
    let mut g = Fnv(FNV64_OFFSET);
    g.f32s(&m.positions); g.u32s(&m.indices); g.f64s(&m.origin);
    let mut f = Fnv(g.0);
    f.f32s(&m.normals); f.f32s(&m.color);
    f.b(format!("{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{}", m.ifc_type, m.global_id, m.name,
        m.presentation_layer, m.material_name, m.geometry_item_id, m.material_id, m.properties,
        m.geometry_class).as_bytes());
    if let Some(v) = &m.uvs { f.b(b"uv"); f.f32s(v); }
    if let Some(t) = &m.texture { f.b(b"tex"); f.b(&serde_json::to_vec(t).unwrap()); }
    if let Some(v) = &m.local_bounds { f.b(b"lb"); f.f32s(v); }
    if let Some(v) = &m.local_to_world { f.b(b"lw"); f.f64s(v); }
    (g.0, f.0)
}

fn edges<K: std::hash::Hash + Eq>(m: &MeshData, key: impl Fn(usize) -> K) -> (usize, usize) {
    let n = m.positions.len() / 3;
    let mut ids: HashMap<K, u32> = HashMap::new();
    let vid: Vec<u32> = (0..n).map(|i| { let k = ids.len() as u32; *ids.entry(key(i)).or_insert(k) }).collect();
    let mut e: HashMap<(u32, u32), u32> = HashMap::new();
    for t in m.indices.chunks_exact(3) {
        if t.iter().any(|&i| i as usize >= n) { continue; }
        let v = [vid[t[0] as usize], vid[t[1] as usize], vid[t[2] as usize]];
        if v[0] == v[1] || v[1] == v[2] || v[0] == v[2] { continue; }
        for i in 0..3 { let (a, b) = (v[i], v[(i + 1) % 3]); *e.entry((a.min(b), a.max(b))).or_insert(0) += 1; }
    }
    (e.values().filter(|&&c| c == 1).count(), e.values().filter(|&&c| c > 2).count())
}

/// Area and signed volume about the first vertex, in f64.
fn measure(m: &MeshData) -> (f64, f64) {
    let n = m.positions.len() / 3;
    let p = |i: u32| { let i = i as usize * 3; [0, 1, 2].map(|k| m.positions[i + k] as f64 - m.positions[k] as f64) };
    let (mut area, mut vol) = (0.0, 0.0);
    for t in m.indices.chunks_exact(3) {
        if t.iter().any(|&i| i as usize >= n) { continue; }
        let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
        let (u, v) = ([0, 1, 2].map(|k| b[k] - a[k]), [0, 1, 2].map(|k| c[k] - a[k]));
        let x = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        area += (x[0] * x[0] + x[1] * x[1] + x[2] * x[2]).sqrt() / 2.0;
        vol += (a[0] * x[0] + a[1] * x[1] + a[2] * x[2]) / 6.0;
    }
    (area, vol)
}

#[derive(Default)]
struct Sink { boot: Option<QuickMetadataBootstrap>, finishes: Vec<String> }
impl ProcessingSink for Sink {
    fn on_bootstrap(&mut self, b: &QuickMetadataBootstrap) { self.boot = Some(b.clone()); }
    fn on_finishes(&mut self, f: &[Option<ifc_lite_processing::style::SpecularMaterial>]) {
        self.finishes.extend(f.iter().map(|x| format!("{x:?}")));
    }
}

type Rows = Vec<(String, Vec<String>)>;

fn js<T: Serialize>(rows: &[T]) -> Vec<String> { rows.iter().map(|r| serde_json::to_string(r).unwrap()).collect() }

fn data_model(c: &[u8]) -> Rows {
    let x = extract_data_model_with(c, DataModelOptions::for_entities(DataModelEntities::All));
    let (d, s) = (&x.model, &x.model.spatial_hierarchy);
    vec![
        ("dm.counts".into(), vec![format!("total_entities={} project={} refused={:?}", x.total_entities, s.project_id, d.refused)]),
        ("dm.entities".into(), js(&d.entities)),
        ("dm.property_sets".into(), js(&d.property_sets)),
        ("dm.quantity_sets".into(), js(&d.quantity_sets)),
        ("dm.relationships".into(), js(&d.relationships)),
        ("dm.classifications".into(), js(&d.classifications)),
        ("dm.materials".into(), js(&d.materials)),
        ("dm.documents".into(), js(&d.documents)),
        ("dm.spatial_nodes".into(), js(&s.nodes)),
        ("dm.element_to_storey".into(), js(&s.element_to_storey)),
        ("dm.element_to_building".into(), js(&s.element_to_building)),
        ("dm.element_to_site".into(), js(&s.element_to_site)),
        ("dm.element_to_space".into(), js(&s.element_to_space)),
    ]
}

fn symbolic(c: &[u8]) -> Rows {
    let row = match extract_symbolic_data(c) {
        Ok(s) => serde_json::to_string(&s).unwrap(),
        Err(e) => format!("stopped: {e:?}"),
    };
    vec![("symbolic".into(), vec![row])]
}

fn geometry(c: &[u8]) -> (Rows, Vec<String>) {
    let req = ProcessingRequest::full_pass()
        .layer_slicing(true)
        .features(Features::default().quick_metadata_bootstrap(true).finishes(true));
    let mut sink = Sink::default();
    let r = process(c, &req, &mut sink);
    let st = &r.stats;
    let rows = vec![
        ("metadata".into(), vec![serde_json::to_string(&r.metadata).unwrap()]),
        ("bootstrap".into(), vec![serde_json::to_string(&sink.boot).unwrap()]),
        ("finishes".into(), sink.finishes),
        ("frame".into(), vec![format!("{:?} {:?} {:?}", r.mesh_coordinate_space, r.site_transform, r.building_transform)]),
        ("stats".into(), vec![format!("meshes={} vertices={} triangles={} csg_failures={} products_with_failures={} degenerate_dropped={} refused_elements={} refused_prepass={}",
            st.total_meshes, st.total_vertices, st.total_triangles, st.total_csg_failures, st.products_with_failures,
            st.degenerate_triangles_dropped, st.refused_input_elements, st.refused_prepass_records)]),
    ];
    let mut ord: HashMap<u32, u32> = HashMap::new();
    let mut meshes: Vec<String> = r.meshes.iter().map(|m| {
        let o = ord.entry(m.express_id).or_insert(0);
        let (g, f) = hashes(m);
        let (area, vol) = measure(m);
        let (open, nm) = edges(m, |i| [0, 1, 2].map(|k| m.positions[i * 3 + k].to_bits()));
        let (open10, nm10) = edges(m, |i| [0, 1, 2].map(|k| ((m.positions[i * 3 + k] as f64 + m.origin[k]) / 1e-5).round() as i64));
        let row = format!("M\t{}\t{}\t{}\t{}\t{g:016x}\t{f:016x}\t{}\t{}\t{area:.9e}\t{vol:.9e}\t{open}\t{nm}\t{open10}\t{nm10}",
            m.express_id, *o, m.ifc_type, m.geometry_item_id.map_or("-".into(), |i| i.to_string()), m.indices.len() / 3, m.positions.len() / 3);
        *o += 1;
        row
    }).collect();
    if let Some(d) = &st.geometry_diagnostics { for h in &d.worst_hosts {
        meshes.push(format!("F\t{}\t{}\t{}\t{}", h.product_id, h.ifc_type, h.csg_failures, h.first_failure_label.clone().unwrap_or_default().replace(['\t', '\n'], " ")));
    } }
    (rows, meshes)
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let c = std::fs::read(&a[2]).expect("read model");
    let g = catch_unwind(AssertUnwindSafe(|| geometry(&c)));
    let d = catch_unwind(AssertUnwindSafe(|| data_model(&c)));
    let s = catch_unwind(AssertUnwindSafe(|| symbolic(&c)));
    let panicked = [("geometry", g.is_err()), ("data_model", d.is_err()), ("symbolic", s.is_err())];
    let (mut rows, meshes) = g.unwrap_or_default();
    rows.extend(d.unwrap_or_default());
    rows.extend(s.unwrap_or_default());
    let out = std::io::stdout();
    if a[1] == "rows" {
        let mut out = std::io::BufWriter::new(out.lock());
        for (n, r) in &rows { if *n == a[3] { for x in r { writeln!(out, "{x}").unwrap(); } } }
        return;
    }
    let mut f = std::io::BufWriter::new(std::fs::File::create(&a[3]).expect("create out"));
    for (n, bad) in panicked { if bad { writeln!(f, "S\tPANIC.{n}\t1\t0").unwrap(); } }
    for (n, r) in &rows {
        let mut h = Fnv(FNV64_OFFSET);
        for x in r { h.n(x.len()); h.b(x.as_bytes()); }
        let text = if n == "stats" || n == "dm.counts" { r[0].clone() } else { String::new() };
        writeln!(f, "S\t{n}\t{}\t{:016x}\t{text}", r.len(), h.0).unwrap();
    }
    for m in &meshes { writeln!(f, "{m}").unwrap(); }
    f.flush().unwrap();
}
