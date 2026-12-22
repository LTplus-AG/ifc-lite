// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::{cli, index::*, preparation::*};
use arrow::array::{
    Array, ArrayRef, BinaryArray, BooleanArray, Float64Array, ListArray, RecordBatch, StringArray,
    StructArray,
};
use arrow::datatypes::{DataType, Field, Schema};
use parquet::arrow::ArrowWriter;
use parquet::file::properties::WriterProperties;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Barrier};

pub(super) struct Fixture {
    pub(super) root: PathBuf,
    manifest: Manifest,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
impl Fixture {
    pub(super) fn new() -> Self {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let root = std::env::temp_dir().join(format!(
            "ifc-context-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&root).unwrap();
        let bbox_fields = ["xmin", "ymin", "xmax", "ymax"]
            .map(|name| Arc::new(Field::new(name, DataType::Float64, false)));
        let columns: Vec<ArrayRef> = vec![
            Arc::new(Float64Array::from(vec![7.0, 8.0, 179.8, -179.9])),
            Arc::new(Float64Array::from(vec![46.0, 47.0, 0.0, 0.0])),
            Arc::new(Float64Array::from(vec![7.1, 8.1, 179.9, -179.8])),
            Arc::new(Float64Array::from(vec![46.1, 47.1, 0.1, 0.1])),
        ];
        let bbox = StructArray::new(bbox_fields.into(), columns, None);
        let sources = ListArray::new_null(Arc::new(Field::new("item", DataType::Utf8, true)), 4);
        let schema = Arc::new(Schema::new(vec![
            Field::new("id", DataType::Utf8, false),
            Field::new("bbox", bbox.data_type().clone(), false),
            Field::new("geometry", DataType::Binary, false),
            Field::new("height", DataType::Float64, true),
            Field::new("min_height", DataType::Float64, true),
            Field::new("sources", sources.data_type().clone(), true),
            Field::new("has_parts", DataType::Boolean, true),
        ]));
        // A bounded synthetic source-schema fixture, not a claimed Overture extract.
        let geometry: Vec<Vec<u8>> = [(7.0f64, 46.0f64), (8.0, 47.0), (179.8, 0.0), (-179.9, 0.0)]
            .into_iter()
            .map(|(west, south)| {
                let mut wkb = vec![1u8];
                wkb.extend(3u32.to_le_bytes());
                wkb.extend(1u32.to_le_bytes());
                wkb.extend(5u32.to_le_bytes());
                for (x, y) in [
                    (west, south),
                    (west + 0.1, south),
                    (west + 0.1, south + 0.1),
                    (west, south + 0.1),
                    (west, south),
                ] {
                    wkb.extend(x.to_le_bytes());
                    wkb.extend(y.to_le_bytes());
                }
                wkb
            })
            .collect();
        let batch = RecordBatch::try_new(
            schema.clone(),
            vec![
                Arc::new(StringArray::from(vec![
                    "swiss-a", "swiss-b", "east", "west",
                ])),
                Arc::new(bbox),
                Arc::new(BinaryArray::from_iter_values(geometry.iter())),
                Arc::new(Float64Array::from(vec![Some(10.0), None, Some(20.0), None])),
                Arc::new(Float64Array::from(vec![None::<f64>; 4])),
                Arc::new(sources),
                Arc::new(BooleanArray::from(vec![false; 4])),
            ],
        )
        .unwrap();
        let mut bytes = Vec::new();
        let properties = WriterProperties::builder().set_max_row_group_row_count(Some(2))
            .set_key_value_metadata(Some(vec![parquet::file::metadata::KeyValue::new("geo".into(),
                r#"{"version":"1.1.0","primary_column":"geometry","columns":{"geometry":{"encoding":"WKB","geometry_types":["Polygon"]}}}"#.to_string())]))
            .build();
        let mut writer = ArrowWriter::try_new(&mut bytes, schema, Some(properties)).unwrap();
        writer.write(&batch).unwrap();
        writer.close().unwrap();
        std::fs::write(root.join("pilot.parquet"), &bytes).unwrap();
        let manifest = Manifest {
            release: PINNED_RELEASE.into(),
            license: "synthetic-test-only".into(),
            attribution: "IFC-Lite synthetic bounded-input test".into(),
            source_scope: "four synthetic source rows; no provider qualification".into(),
            shards: vec![ShardInput {
                path: "pilot.parquet".into(),
                sha256: hex::encode(Sha256::digest(&bytes)),
                feature_type: "building".into(),
            }],
        };
        Self { root, manifest }
    }
    fn index(&self) -> SourceIndex {
        SourceIndex::admit(
            &self.root,
            self.manifest.clone(),
            Limits::default(),
            &AtomicBool::new(false),
        )
        .unwrap()
    }
    pub(super) fn write_manifest(&self) -> PathBuf {
        let path = self.root.join("manifest.json");
        std::fs::write(&path, serde_json::to_vec(&self.manifest).unwrap()).unwrap();
        path
    }
}
fn bounds(west: f64, south: f64, east: f64, north: f64) -> Bounds {
    Bounds {
        west,
        south,
        east,
        north,
    }
}

#[test]
fn selected_rowgroups_and_exact_columns_are_bounded_13091() {
    let f = Fixture::new();
    let index = f.index();
    let limits = Limits::default();
    let plan = index.query(bounds(6.9, 45.9, 7.2, 46.2), limits).unwrap();
    assert_eq!(plan.selections.len(), 1);
    assert_eq!(plan.selections[0].groups, vec![0]);
    assert_eq!(plan.scanned_rows, 2);
    let result = index
        .read_plan(&plan, limits, &AtomicBool::new(false))
        .unwrap();
    assert_eq!(result.scanned_rows, 2);
    assert_eq!(result.matched_rows, 1);
    let ids = result.batches[0]
        .column_by_name("id")
        .unwrap()
        .as_any()
        .downcast_ref::<StringArray>()
        .unwrap();
    assert_eq!(ids.value(0), "swiss-a");
    let height = result.batches[0]
        .column_by_name("height")
        .unwrap()
        .as_any()
        .downcast_ref::<Float64Array>()
        .unwrap();
    assert_eq!(height.value(0), 10.0);
    assert!(result.batches[0]
        .column_by_name("sources")
        .unwrap()
        .is_null(0));
    assert!(index.admission_bytes > plan.declared_decode_bytes);
    let mut tiny = limits;
    tiny.max_rows = 1;
    assert!(index
        .query(plan.bounds, tiny)
        .unwrap_err()
        .contains("scanned rows cap"));
}

#[test]
fn dateline_dense_sparse_and_prepared_intermediate_states_13091() {
    let f = Fixture::new();
    let index = f.index();
    let limits = Limits::default();
    let crossing = index
        .query(bounds(179.7, -1.0, -179.7, 1.0), limits)
        .unwrap();
    assert_eq!(crossing.selections[0].groups, vec![1]);
    assert_eq!(
        index
            .read_plan(&crossing, limits, &AtomicBool::new(false))
            .unwrap()
            .matched_rows,
        2
    );
    let dense = index
        .query(bounds(-180.0, -90.0, 180.0, 90.0), limits)
        .unwrap();
    assert_eq!(dense.scanned_rows, 4);
    let report = cli::pilot(&f.write_manifest(), bounds(7.0, 46.0, 7.1, 46.1)).unwrap();
    assert!(matches!(
        report.result,
        PreparationResult::Prepared { .. }
    ));
    let path = std::path::Path::new(report.artifact_directory.as_ref().unwrap()).join("footprints.citymodel.json");
    let model: ifc_lite_city_model::CityModel = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert!(model.complete);
    assert_eq!(model.features.len(), 1);
    assert_eq!(model.features[0].id, "swiss-a");
    assert_eq!(model.features[0].mesh.indices.len(), 6);
    assert_eq!(model.features[0].attributes["source_height"], 10.0);
    assert_eq!(model.features[0].attributes["source_min_height"], serde_json::Value::Null);
    assert!(!report.cache_hit);
    let warm = cli::pilot(&f.write_manifest(), bounds(7.0, 46.0, 7.1, 46.1)).unwrap();
    assert!(warm.cache_hit);
    assert_eq!(std::fs::read(&path).unwrap(), serde_json::to_vec(&model).unwrap());
    let empty = cli::pilot(&f.write_manifest(), bounds(30.0, 20.0, 31.0, 21.0)).unwrap();
    assert!(matches!(empty.result, PreparationResult::NoSource { .. }));
    assert_eq!(empty.selected_row_groups, 0);
    assert_eq!(empty.scanned_rows, 0);
    eprintln!("pilot measured admission={} bytes selected_decode={} bytes scanned={} matched={} retained_arrays={} bytes",
        report.admission_bytes, report.declared_selected_decode_bytes, report.scanned_rows, report.matched_rows, report.retained_array_bytes);
}

#[test]
fn source_integrity_path_caps_and_immutable_bytes_are_enforced_13091() {
    let f = Fixture::new();
    let index = f.index();
    std::fs::write(f.root.join("pilot.parquet"), b"changed after admission").unwrap();
    let plan = index
        .query(bounds(-180.0, -90.0, 180.0, 90.0), Limits::default())
        .unwrap();
    assert_eq!(
        index
            .read_plan(&plan, Limits::default(), &AtomicBool::new(false))
            .unwrap()
            .matched_rows,
        4
    );
    assert!(SourceIndex::admit(
        &f.root,
        f.manifest.clone(),
        Limits::default(),
        &AtomicBool::new(false)
    )
    .is_err());
    for path in [
        "../secret",
        "/tmp/secret",
        "https://example.com/file",
        "s3://bucket/*",
    ] {
        let mut manifest = f.manifest.clone();
        manifest.shards[0].path = path.into();
        assert!(SourceIndex::admit(
            &f.root,
            manifest,
            Limits::default(),
            &AtomicBool::new(false)
        )
        .is_err());
    }
    let f = Fixture::new();
    let limits = Limits {
        max_source_bytes: 1,
        ..Limits::default()
    };
    assert!(
        SourceIndex::admit(&f.root, f.manifest.clone(), limits, &AtomicBool::new(false)).is_err()
    );
    assert!(SourceIndex::admit(
        &f.root,
        f.manifest.clone(),
        Limits::default(),
        &AtomicBool::new(true)
    )
    .is_err());
    let index = f.index();
    let mut plan = index
        .query(bounds(-180.0, -90.0, 180.0, 90.0), Limits::default())
        .unwrap();
    plan.scanned_rows = 0;
    assert!(index
        .read_plan(&plan, Limits::default(), &AtomicBool::new(false))
        .is_err());
}

#[test]
fn same_key_singleflight_executes_once_and_geometry_inputs_change_key_13091() {
    let store = Arc::new(PreparationStore::new(2, 8, 1024));
    let calls = Arc::new(AtomicUsize::new(0));
    let gate = Arc::new(Barrier::new(3));
    let threads: Vec<_> = (0..2)
        .map(|_| {
            let (store, calls, gate) = (store.clone(), calls.clone(), gate.clone());
            std::thread::spawn(move || {
                gate.wait();
                store
                    .run("same".into(), &AtomicBool::new(false), || {
                        calls.fetch_add(1, Ordering::Relaxed);
                        Ok(PreparationResult::NoSource {
                            reason: "no height transform".into(),
                        })
                    })
                    .unwrap()
            })
        })
        .collect();
    gate.wait();
    let values: Vec<_> = threads.into_iter().map(|t| t.join().unwrap()).collect();
    assert_eq!(calls.load(Ordering::Relaxed), 1);
    assert!(Arc::ptr_eq(&values[0], &values[1]));
    let f = Fixture::new();
    let plan = f
        .index()
        .query(bounds(7.0, 46.0, 7.1, 46.1), Limits::default())
        .unwrap();
    assert_ne!(
        job_key(&plan, &serde_json::json!({"height":"measured"})).unwrap(),
        job_key(&plan, &serde_json::json!({"height":"estimated"})).unwrap()
    );
}

fn minimal_glb() -> Vec<u8> {
    let mut json = br#"{"asset":{"version":"2.0"}}"#.to_vec();
    while !json.len().is_multiple_of(4) {
        json.push(b' ');
    }
    let mut bytes = b"glTF".to_vec();
    bytes.extend(2u32.to_le_bytes());
    bytes.extend(((20 + json.len()) as u32).to_le_bytes());
    bytes.extend((json.len() as u32).to_le_bytes());
    bytes.extend(0x4e4f534au32.to_le_bytes());
    bytes.extend(json);
    bytes
}
#[test]
fn failed_transaction_never_publishes_partial_artifacts_and_caps_apply_13091() {
    let bytes = minimal_glb();
    let hash = hex::encode(Sha256::digest(&bytes));
    let store = PreparationStore::new(1, 4, 1024);
    let failed = store
        .run("failed".into(), &AtomicBool::new(false), || {
            let catalog = CompleteCatalog::validate(
                vec![
                    ("ok.glb".into(), hash.clone(), bytes.clone()),
                    ("bad.glb".into(), hash.clone(), b"truncated".to_vec()),
                ],
                1024,
            )?;
            Ok(PreparationResult::Prepared {
                catalog: Arc::new(catalog),
            })
        })
        .unwrap();
    assert!(matches!(failed.as_ref(), PreparationResult::Failed { .. }));
    assert!(
        CompleteCatalog::validate(vec![("one.glb".into(), hash.clone(), bytes.clone())], 1)
            .is_err()
    );
    let prepared = store
        .run("prepared".into(), &AtomicBool::new(false), || {
            Ok(PreparationResult::Prepared {
                catalog: Arc::new(CompleteCatalog::validate(
                    vec![("one.glb".into(), hash, bytes)],
                    1024,
                )?),
            })
        })
        .unwrap();
    assert!(
        matches!(prepared.as_ref(), PreparationResult::Prepared { catalog } if catalog.artifacts.len() == 1)
    );
    assert!(store
        .run("cancel".into(), &AtomicBool::new(true), || unreachable!())
        .is_err());
}

#[test]
fn active_job_entry_and_cache_budgets_are_visible_failures_13091() {
    let store = Arc::new(PreparationStore::new(1, 2, 1));
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel();
    let worker_store = store.clone();
    let worker = std::thread::spawn(move || {
        worker_store
            .run("active".into(), &AtomicBool::new(false), || {
                started_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                Ok(PreparationResult::NoSource {
                    reason: "bounded test".into(),
                })
            })
            .unwrap()
    });
    started_rx.recv().unwrap();
    assert!(store
        .run("other".into(), &AtomicBool::new(false), || unreachable!())
        .unwrap_err()
        .contains("concurrency"));
    release_tx.send(()).unwrap();
    worker.join().unwrap();
    let bytes = minimal_glb();
    let hash = hex::encode(Sha256::digest(&bytes));
    let result = store
        .run("over-cache".into(), &AtomicBool::new(false), || {
            Ok(PreparationResult::Prepared {
                catalog: Arc::new(CompleteCatalog::validate(
                    vec![("test.glb".into(), hash, bytes)],
                    1024,
                )?),
            })
        })
        .unwrap();
    assert!(
        matches!(result.as_ref(), PreparationResult::Failed { reason } if reason.contains("cache bytes cap"))
    );
    assert!(store
        .run(
            "entry-overflow".into(),
            &AtomicBool::new(false),
            || unreachable!()
        )
        .unwrap_err()
        .contains("entries cap"));
}

#[test]
fn durable_preparation_rejects_cancelled_partial_and_corrupted_artifacts_p1() {
    let f = Fixture::new();
    let report = cli::pilot(&f.write_manifest(), bounds(7.0,46.0,7.1,46.1)).unwrap();
    let directory = std::path::Path::new(report.artifact_directory.as_ref().unwrap());
    let key = directory.file_name().unwrap().to_str().unwrap();
    let root = directory.parent().unwrap();
    let bytes = std::fs::read(directory.join("footprints.citymodel.json")).unwrap();
    let other = "a".repeat(64);
    assert!(super::durable::publish(root, &other, bytes.clone(), &AtomicBool::new(true)).is_err());
    assert!(!root.join(&other).exists());
    let temporary = root.join(".tmp-123456-0");
    std::fs::create_dir(&temporary).unwrap();
    std::fs::write(temporary.join("footprints.citymodel.json"), b"partial").unwrap();
    assert!(super::durable::load(root, &other).unwrap().is_none());
    let published = super::durable::publish(root, &other, bytes, &AtomicBool::new(false)).unwrap();
    assert_eq!(published.artifacts.len(),1);
    std::fs::write(directory.join("footprints.citymodel.json"), b"{}").unwrap();
    assert!(super::durable::load(root,key).is_err());
    assert!(super::durable::load(root,"../bad").is_err());
    assert!(super::durable::encode_bounded(&vec!["large";100],10).is_err());
}

#[test]
fn preparation_preserves_parts_unknown_heights_and_holes_p1() {
    // Stated invariant: a 4x4 exterior with a 1x1 hole covers exactly 15 square degrees.
    let rings = [
        vec![[0f64,0.],[4.,0.],[4.,4.],[0.,4.],[0.,0.]],
        vec![[1.,1.],[1.,2.],[2.,2.],[2.,1.],[1.,1.]],
    ];
    let mut bytes = vec![1]; bytes.extend(3u32.to_le_bytes()); bytes.extend(2u32.to_le_bytes());
    for ring in rings { bytes.extend((ring.len() as u32).to_le_bytes()); for p in ring { for v in p { bytes.extend(v.to_le_bytes()); } } }
    let fields = vec![
        Field::new("id",DataType::Utf8,false), Field::new("geometry",DataType::Binary,false),
        Field::new("height",DataType::Float32,true), Field::new("min_height",DataType::Float32,true),
        Field::new("building_id",DataType::Utf8,false),
    ];
    let batch = RecordBatch::try_new(Arc::new(Schema::new(fields)),vec![
        Arc::new(StringArray::from(vec!["part-a"])), Arc::new(BinaryArray::from_iter_values([bytes.as_slice()])),
        Arc::new(arrow::array::Float32Array::from(vec![Some(12.5f32)])),
        Arc::new(arrow::array::Float32Array::from(vec![None::<f32>])),
        Arc::new(StringArray::from(vec!["outside-parent"])),
    ]).unwrap();
    let model = super::footprints::prepare_footprints(&[batch],&AtomicBool::new(false)).unwrap();
    let feature = &model.features[0];
    assert_eq!(feature.parents, vec!["outside-parent"]);
    assert_eq!(feature.attributes["source_height"], 12.5);
    assert_eq!(feature.attributes["source_min_height"],serde_json::Value::Null);
    assert_eq!(feature.attributes["source_wkb_hex"],hex::encode(bytes));
    assert_eq!(model.metadata["trusted_placement"],false);
    assert!(feature.mesh.positions.chunks_exact(3).all(|p|p[2] == 0.));
    let mut area = 0.;
    for t in feature.mesh.indices.chunks_exact(3) {
        let point = |i:u32| { let offset=i as usize*3; [f64::from(feature.mesh.positions[offset]),f64::from(feature.mesh.positions[offset+1])] };
        let [a,b,c] = [point(t[0]),point(t[1]),point(t[2])];
        area += ((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])).abs()*0.5;
    }
    assert!((area-15.).abs()<1e-9);
}

#[test]
fn geoparquet_declared_crs84_is_admitted_without_accepting_unknown_frame_p1() {
    let metadata = |crs: &str| vec![parquet::file::metadata::KeyValue::new("geo".into(),format!(
        r#"{{"primary_column":"geometry","columns":{{"geometry":{{"encoding":"WKB","crs":{crs}}}}}}}"#))];
    let crs84 = metadata(r#"{"id":{"authority":"OGC","code":"CRS84"}}"#);
    assert!(super::reader::validate_geoparquet(Some(&crs84)).is_ok());
    assert!(super::reader::validate_geoparquet(Some(&metadata("null"))).is_err());
    assert!(super::reader::validate_geoparquet(Some(&metadata(r#"{"id":{"authority":"EPSG","code":3857}}"#))).is_err());
}

#[test]
fn preparation_refuses_wkb_outside_declared_crs84_domain_p1() {
    // A metadata declaration cannot turn projected XY into geographic degrees.
    for (west, south) in [(181.0_f64, 46.0_f64), (7.0, 91.0)] {
        let mut bytes = vec![1];
        bytes.extend(3u32.to_le_bytes());
        bytes.extend(1u32.to_le_bytes());
        bytes.extend(4u32.to_le_bytes());
        for [x,y] in [[west,south],[west+0.01,south],[west,south+0.01],[west,south]] {
            bytes.extend(x.to_le_bytes()); bytes.extend(y.to_le_bytes());
        }
        let batch = RecordBatch::try_from_iter(vec![
            ("id", Arc::new(StringArray::from(vec!["invalid"])) as ArrayRef),
            ("geometry", Arc::new(BinaryArray::from_iter_values([bytes.as_slice()])) as ArrayRef),
        ]).unwrap();
        let error = super::footprints::prepare_footprints(&[batch], &AtomicBool::new(false)).unwrap_err();
        assert!(error.contains("CRS84"), "{error}");
    }
}
