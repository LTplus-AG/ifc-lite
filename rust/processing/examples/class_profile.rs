// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Per-geometry-class CPU timing and count profiler across an IFC model corpus.
//!
//! Usage:
//!   cargo run --profile profiling -p ifc-lite-processing --features class-timings \
//!     --example class_profile -- [--single-thread] [--json] <model.ifc>...
//!
//! In `--single-thread` mode (pinned to 1 rayon worker), every phase and class
//! timer is strictly additive CPU time with zero thread-overlap distortion.

use ifc_lite_geometry::class_timings::{
    self, ClassStats, ClassTimingsSnapshot, GeomClass, ProfileKind, ProfileStats,
    GEOM_CLASS_COUNT, PROFILE_KIND_COUNT,
};
use ifc_lite_processing::{process, ProcessingRequest};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::Instant;

struct ModelReport {
    path: String,
    file_mb: f64,
    total_ms: f64,
    parse_ms: f64,
    entity_scan_ms: f64,
    lookup_ms: f64,
    preprocess_ms: f64,
    geometry_ms: f64,
    meshes: usize,
    vertices: usize,
    triangles: usize,
    timings: ClassTimingsSnapshot,
}

fn ns_to_ms(ns: u64) -> f64 {
    ns as f64 / 1_000_000.0
}

fn is_target_class(cls: GeomClass) -> bool {
    matches!(
        cls,
        GeomClass::Extrusion | GeomClass::SweptDisk | GeomClass::Revolved | GeomClass::SweptArea
    )
}

fn run_model(path: &PathBuf) -> Result<ModelReport, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let file_mb = bytes.len() as f64 / (1024.0 * 1024.0);
    class_timings::reset();
    let request = ProcessingRequest::full_pass();
    let t0 = Instant::now();
    let res = process(&bytes, &request, &mut ());
    let wall_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let timings = class_timings::snapshot();
    let s = &res.stats;
    Ok(ModelReport {
        path: path.display().to_string(),
        file_mb,
        total_ms: wall_ms.max(s.total_time_ms as f64),
        parse_ms: s.parse_time_ms as f64,
        entity_scan_ms: s.entity_scan_time_ms as f64,
        lookup_ms: s.lookup_time_ms as f64,
        preprocess_ms: s.preprocess_time_ms as f64,
        geometry_ms: s.geometry_time_ms as f64,
        meshes: s.total_meshes,
        vertices: s.total_vertices,
        triangles: s.total_triangles,
        timings,
    })
}

fn accumulate_totals(
    reports: &[ModelReport],
) -> (Vec<ClassStats>, Vec<ProfileStats>, ClassTimingsSnapshot) {
    let mut cls_tot = vec![ClassStats::default(); GEOM_CLASS_COUNT];
    let mut prof_tot = vec![ProfileStats::default(); PROFILE_KIND_COUNT];
    let mut extra = class_timings::snapshot();
    extra.cache_hits = 0;
    extra.cache_misses = 0;
    extra.cache_admit_ns = 0;
    extra.cache_hash_ns = 0;
    extra.bool_source_ns = 0;
    extra.bool_num_ns = 0;
    extra.void_cut_count = 0;
    extra.void_cut_ns = 0;
    extra.void_clean_ns = 0;
    extra.hygiene_ns = 0;
    extra.place_ns = 0;
    extra.weld_ns = 0;
    extra.normals_ns = 0;
    extra.degen_ns = 0;
    extra.build_mesh_ns = 0;

    for r in reports {
        for (cls, st) in &r.timings.classes {
            let t = &mut cls_tot[*cls as usize];
            t.lower_count += st.lower_count;
            t.lower_ns += st.lower_ns;
            t.eval_count += st.eval_count;
            t.eval_ns += st.eval_ns;
            t.vertices += st.vertices;
            t.triangles += st.triangles;
            t.bool_op_count += st.bool_op_count;
            t.bool_op_ns += st.bool_op_ns;
            t.bool_op_tris += st.bool_op_tris;
        }
        for (pk, st) in &r.timings.profiles {
            let t = &mut prof_tot[*pk as usize];
            t.count += st.count;
            t.profile_ns += st.profile_ns;
            t.params_ns += st.params_ns;
            t.eval_ns += st.eval_ns;
            t.vertices += st.vertices;
            t.triangles += st.triangles;
        }
        extra.cache_hits += r.timings.cache_hits;
        extra.cache_misses += r.timings.cache_misses;
        extra.cache_admit_ns += r.timings.cache_admit_ns;
        extra.cache_hash_ns += r.timings.cache_hash_ns;
        extra.bool_source_ns += r.timings.bool_source_ns;
        extra.bool_num_ns += r.timings.bool_num_ns;
        extra.void_cut_count += r.timings.void_cut_count;
        extra.void_cut_ns += r.timings.void_cut_ns;
        extra.void_clean_ns += r.timings.void_clean_ns;
        extra.hygiene_ns += r.timings.hygiene_ns;
        extra.place_ns += r.timings.place_ns;
        extra.weld_ns += r.timings.weld_ns;
        extra.normals_ns += r.timings.normals_ns;
        extra.degen_ns += r.timings.degen_ns;
        extra.build_mesh_ns += r.timings.build_mesh_ns;
    }
    (cls_tot, prof_tot, extra)
}

fn print_summary(
    reports: &[ModelReport],
    cls_tot: &[ClassStats],
    prof_tot: &[ProfileStats],
    extra: &ClassTimingsSnapshot,
) {
    let sum_mb: f64 = reports.iter().map(|r| r.file_mb).sum();
    let sum_total_ms: f64 = reports.iter().map(|r| r.total_ms).sum();
    let sum_parse_ms: f64 = reports.iter().map(|r| r.parse_ms).sum();
    let sum_geom_ms: f64 = reports.iter().map(|r| r.geometry_ms).sum();
    let sum_tris: usize = reports.iter().map(|r| r.triangles).sum();

    eprintln!(
        "\n=== CORPUS SUMMARY ({} models, {:.1} MB, {} tris) ===",
        reports.len(),
        sum_mb,
        sum_tris
    );
    eprintln!(
        "  total: {:.1} ms | parse: {:.1} ms ({:.1}%) | geometry: {:.1} ms ({:.1}%)",
        sum_total_ms,
        sum_parse_ms,
        sum_parse_ms / sum_total_ms.max(1.0) * 100.0,
        sum_geom_ms,
        sum_geom_ms / sum_total_ms.max(1.0) * 100.0,
    );

    eprintln!("\n--- Per-Class Breakdown (direct items + boolean leaf operands) ---");
    eprintln!(
        "{:<30} {:>8} {:>9} {:>9} {:>9} {:>10} {:>8} {:>9} {:>7}",
        "Class", "Count", "Lower ms", "Eval ms", "Total ms", "Triangles", "BoolOp#", "BoolOpMs", "%Tot"
    );
    let mut target_eval_ns = 0u64;
    let mut target_lower_ns = 0u64;
    let mut target_bool_ns = 0u64;
    let mut target_count = 0u64;
    let mut target_tris = 0u64;

    for &cls in &GeomClass::ALL {
        let s = &cls_tot[cls as usize];
        if s.lower_count == 0 && s.eval_count == 0 && s.bool_op_count == 0 {
            continue;
        }
        let tot_ms = ns_to_ms(s.lower_ns + s.eval_ns + s.bool_op_ns);
        let pct_tot = tot_ms / sum_total_ms.max(1.0) * 100.0;
        eprintln!(
            "{:<30} {:>8} {:>9.2} {:>9.2} {:>9.2} {:>10} {:>8} {:>9.2} {:>6.2}%",
            cls.name(),
            s.eval_count,
            ns_to_ms(s.lower_ns),
            ns_to_ms(s.eval_ns),
            tot_ms,
            s.triangles,
            s.bool_op_count,
            ns_to_ms(s.bool_op_ns),
            pct_tot,
        );
        if is_target_class(cls) {
            target_eval_ns += s.eval_ns;
            target_lower_ns += s.lower_ns;
            target_bool_ns += s.bool_op_ns;
            target_count += s.eval_count + s.bool_op_count;
            target_tris += s.triangles + s.bool_op_tris;
        }
    }

    let tgt_eval_ms = ns_to_ms(target_eval_ns);
    let tgt_all_ms = ns_to_ms(target_lower_ns + target_eval_ns + target_bool_ns);
    eprintln!("\n--- Target 4 Classes (Extrusion + SweptDisk + Revolved + SweptArea) ---");
    eprintln!(
        "  items: {} | tris: {} ({:.1}% of corpus tris)",
        target_count,
        target_tris,
        target_tris as f64 / sum_tris.max(1) as f64 * 100.0
    );
    eprintln!(
        "  pure eval: {:.2} ms ({:.2}% of geometry, {:.2}% of total load)",
        tgt_eval_ms,
        tgt_eval_ms / sum_geom_ms.max(1.0) * 100.0,
        tgt_eval_ms / sum_total_ms.max(1.0) * 100.0
    );
    eprintln!(
        "  lower+eval+boolOp: {:.2} ms ({:.2}% of geometry, {:.2}% of total load)",
        tgt_all_ms,
        tgt_all_ms / sum_geom_ms.max(1.0) * 100.0,
        tgt_all_ms / sum_total_ms.max(1.0) * 100.0
    );

    eprintln!("\n--- IfcExtrudedAreaSolid Profile Breakdown ---");
    eprintln!(
        "{:<34} {:>8} {:>9} {:>9} {:>9} {:>10}",
        "Profile", "Count", "Prof ms", "Param ms", "Eval ms", "Triangles"
    );
    for &pk in &ProfileKind::ALL {
        let s = &prof_tot[pk as usize];
        if s.count == 0 {
            continue;
        }
        eprintln!(
            "{:<34} {:>8} {:>9.2} {:>9.2} {:>9.2} {:>10}",
            pk.name(),
            s.count,
            ns_to_ms(s.profile_ns),
            ns_to_ms(s.params_ns),
            ns_to_ms(s.eval_ns),
            s.triangles,
        );
    }

    eprintln!("\n--- Other Geometry Sub-Phases ---");
    eprintln!(
        "  void cuts ({}): cut {:.1} ms + clean {:.1} ms ({:.1}% total)",
        extra.void_cut_count,
        ns_to_ms(extra.void_cut_ns),
        ns_to_ms(extra.void_clean_ns),
        ns_to_ms(extra.void_cut_ns + extra.void_clean_ns) / sum_total_ms.max(1.0) * 100.0
    );
    eprintln!(
        "  boolean steps: source {:.1} ms | numerical {:.1} ms ({:.1}% total)",
        ns_to_ms(extra.bool_source_ns),
        ns_to_ms(extra.bool_num_ns),
        ns_to_ms(extra.bool_source_ns + extra.bool_num_ns) / sum_total_ms.max(1.0) * 100.0
    );
    eprintln!(
        "  item cache: {} hits / {} misses | admit {:.1} ms | hash {:.1} ms",
        extra.cache_hits,
        extra.cache_misses,
        ns_to_ms(extra.cache_admit_ns),
        ns_to_ms(extra.cache_hash_ns),
    );
    eprintln!(
        "  hygiene: {:.1} ms | placement: {:.1} ms | normals: {:.1} ms | build_mesh: {:.1} ms (weld {:.1}, degen {:.1})",
        ns_to_ms(extra.hygiene_ns),
        ns_to_ms(extra.place_ns),
        ns_to_ms(extra.normals_ns),
        ns_to_ms(extra.build_mesh_ns),
        ns_to_ms(extra.weld_ns),
        ns_to_ms(extra.degen_ns),
    );
}

fn build_json(
    reports: &[ModelReport],
    cls_tot: &[ClassStats],
    prof_tot: &[ProfileStats],
    extra: &ClassTimingsSnapshot,
    single_thread: bool,
) -> Value {
    let classes: Vec<Value> = GeomClass::ALL
        .iter()
        .filter_map(|&cls| {
            let s = &cls_tot[cls as usize];
            if s.lower_count == 0 && s.eval_count == 0 && s.bool_op_count == 0 {
                return None;
            }
            Some(json!({
                "class": cls.name(),
                "target": is_target_class(cls),
                "lowerCount": s.lower_count,
                "lowerMs": ns_to_ms(s.lower_ns),
                "evalCount": s.eval_count,
                "evalMs": ns_to_ms(s.eval_ns),
                "vertices": s.vertices,
                "triangles": s.triangles,
                "boolOpCount": s.bool_op_count,
                "boolOpMs": ns_to_ms(s.bool_op_ns),
                "boolOpTris": s.bool_op_tris,
            }))
        })
        .collect();

    let profiles: Vec<Value> = ProfileKind::ALL
        .iter()
        .filter_map(|&pk| {
            let s = &prof_tot[pk as usize];
            if s.count == 0 {
                return None;
            }
            Some(json!({
                "profile": pk.name(),
                "count": s.count,
                "profileMs": ns_to_ms(s.profile_ns),
                "paramsMs": ns_to_ms(s.params_ns),
                "evalMs": ns_to_ms(s.eval_ns),
                "vertices": s.vertices,
                "triangles": s.triangles,
            }))
        })
        .collect();

    let models: Vec<Value> = reports
        .iter()
        .map(|r| {
            let target_eval_ms: f64 = r
                .timings
                .classes
                .iter()
                .filter(|(c, _)| is_target_class(*c))
                .map(|(_, s)| ns_to_ms(s.eval_ns))
                .sum();
            let target_lower_ms: f64 = r
                .timings
                .classes
                .iter()
                .filter(|(c, _)| is_target_class(*c))
                .map(|(_, s)| ns_to_ms(s.lower_ns))
                .sum();
            let target_count: u64 = r
                .timings
                .classes
                .iter()
                .filter(|(c, _)| is_target_class(*c))
                .map(|(_, s)| s.eval_count + s.bool_op_count)
                .sum();
            let brep_eval_ms: f64 = r
                .timings
                .classes
                .iter()
                .filter(|(c, _)| matches!(c, GeomClass::FacetedBrep))
                .map(|(_, s)| ns_to_ms(s.lower_ns + s.eval_ns))
                .sum();
            json!({
                "path": r.path,
                "fileMb": r.file_mb,
                "totalMs": r.total_ms,
                "parseMs": r.parse_ms,
                "entityScanMs": r.entity_scan_ms,
                "lookupMs": r.lookup_ms,
                "preprocessMs": r.preprocess_ms,
                "geometryMs": r.geometry_ms,
                "meshes": r.meshes,
                "vertices": r.vertices,
                "triangles": r.triangles,
                "targetCount": target_count,
                "targetLowerMs": target_lower_ms,
                "targetEvalMs": target_eval_ms,
                "brepMs": brep_eval_ms,
                "voidCutMs": ns_to_ms(r.timings.void_cut_ns + r.timings.void_clean_ns),
                "boolNumMs": ns_to_ms(r.timings.bool_num_ns),
            })
        })
        .collect();

    json!({
        "singleThread": single_thread,
        "modelCount": reports.len(),
        "totalMb": reports.iter().map(|r| r.file_mb).sum::<f64>(),
        "totalMs": reports.iter().map(|r| r.total_ms).sum::<f64>(),
        "parseMs": reports.iter().map(|r| r.parse_ms).sum::<f64>(),
        "geometryMs": reports.iter().map(|r| r.geometry_ms).sum::<f64>(),
        "totalMeshes": reports.iter().map(|r| r.meshes).sum::<usize>(),
        "totalVertices": reports.iter().map(|r| r.vertices).sum::<usize>(),
        "totalTriangles": reports.iter().map(|r| r.triangles).sum::<usize>(),
        "classes": classes,
        "extrusionProfiles": profiles,
        "subPhases": {
            "cacheHits": extra.cache_hits,
            "cacheMisses": extra.cache_misses,
            "cacheAdmitMs": ns_to_ms(extra.cache_admit_ns),
            "cacheHashMs": ns_to_ms(extra.cache_hash_ns),
            "boolSourceMs": ns_to_ms(extra.bool_source_ns),
            "boolNumMs": ns_to_ms(extra.bool_num_ns),
            "voidCutCount": extra.void_cut_count,
            "voidCutMs": ns_to_ms(extra.void_cut_ns),
            "voidCleanMs": ns_to_ms(extra.void_clean_ns),
            "hygieneMs": ns_to_ms(extra.hygiene_ns),
            "placeMs": ns_to_ms(extra.place_ns),
            "normalsMs": ns_to_ms(extra.normals_ns),
            "weldMs": ns_to_ms(extra.weld_ns),
            "degenMs": ns_to_ms(extra.degen_ns),
            "buildMeshMs": ns_to_ms(extra.build_mesh_ns),
        },
        "models": models,
    })
}

fn main() {
    let mut single_thread = false;
    let mut emit_json = false;
    let mut paths: Vec<PathBuf> = Vec::new();
    for arg in std::env::args().skip(1) {
        match arg.as_str() {
            "--single-thread" => single_thread = true,
            "--json" => emit_json = true,
            other => paths.push(PathBuf::from(other)),
        }
    }
    if single_thread {
        let _ = rayon::ThreadPoolBuilder::new().num_threads(1).build_global();
    }
    assert!(!paths.is_empty(), "usage: class_profile [--single-thread] [--json] <model.ifc>...");

    let mut reports = Vec::with_capacity(paths.len());
    for (idx, p) in paths.iter().enumerate() {
        eprint!("[{}/{}] {} ... ", idx + 1, paths.len(), p.display());
        match run_model(p) {
            Ok(r) => {
                eprintln!(
                    "{:.1} MB | total {:.0} ms (parse {:.0}, geom {:.0}) | {} tris",
                    r.file_mb, r.total_ms, r.parse_ms, r.geometry_ms, r.triangles
                );
                reports.push(r);
            }
            Err(e) => eprintln!("ERR: {e}"),
        }
    }
    let (cls_tot, prof_tot, extra) = accumulate_totals(&reports);
    print_summary(&reports, &cls_tot, &prof_tot, &extra);
    if emit_json {
        let val = build_json(&reports, &cls_tot, &prof_tot, &extra, single_thread);
        println!("{}", serde_json::to_string_pretty(&val).expect("serialize json"));
    }
}
