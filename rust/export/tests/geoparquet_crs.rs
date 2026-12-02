// SPDX-License-Identifier: MPL-2.0
//! The GeoParquet `geo.columns.Footprint.crs` that `export_geoparquet`
//! writes, through the public API: full PROJJSON for a CRS the export can
//! define, `null` (unknown) with a warning otherwise.
//!
//! The PROJJSON is checked against `fixtures/projjson_snapshots.json`, PROJ's
//! own definitions written straight from pyproj, independent of the bundled
//! table and the Rust UTM builder:
//!
//! ```text
//! CRS.from_epsg(code).to_json() minus $schema, scope, area, bbox, usages, remarks
//! ```
#![cfg(feature = "parquet-bos")]

use std::sync::atomic::{AtomicUsize, Ordering};

use ifc_lite_export::{export_geoparquet, GeoParquetExport};
use parquet::file::reader::{FileReader, SerializedFileReader};
use serde_json::Value;

/// A 10 x 4 x 3 m wall at the origin; `georef` is a map conversion block
/// (target CRS `#90`) or empty.
fn model(georef: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#2=IFCUNITASSIGNMENT((#1));\n#3=IFCCARTESIANPOINT((0.,0.,0.));\n#4=IFCAXIS2PLACEMENT3D(#3,$,$);\n\
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);\n#6=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#5,$,.MODEL_VIEW.,$);\n\
#7=IFCPROJECT('0Prj0000000000000000P1',$,'Demo',$,$,$,$,(#5),#2);\n{georef}\n\
#10=IFCCARTESIANPOINT((0.,0.));\n#11=IFCCARTESIANPOINT((10.,0.));\n#12=IFCCARTESIANPOINT((10.,4.));\n#13=IFCCARTESIANPOINT((0.,4.));\n\
#14=IFCPOLYLINE((#10,#11,#12,#13,#10));\n#15=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#14);\n#16=IFCDIRECTION((0.,0.,1.));\n\
#17=IFCEXTRUDEDAREASOLID(#15,#4,#16,3.);\n#18=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#17));\n#19=IFCPRODUCTDEFINITIONSHAPE($,$,(#18));\n\
#30=IFCLOCALPLACEMENT($,#4);\n#40=IFCSITE('0Sit0000000000000000S1',$,'Site',$,$,#30,$,$,.ELEMENT.,$,$,$,$,$);\n\
#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#30,$,$,.ELEMENT.,$,$,$);\n\
#42=IFCBUILDINGSTOREY('0Sty0000000000000000T1',$,'Ground',$,$,#30,$,$,.ELEMENT.,0.);\n\
#50=IFCWALL('0Wal0000000000000000W1',$,'Wall',$,$,#30,#19,$,.SOLIDWALL.);\n\
#60=IFCRELAGGREGATES('0Rel0000000000000000A1',$,$,$,#7,(#40));\n#61=IFCRELAGGREGATES('0Rel0000000000000000A2',$,$,$,#40,(#41));\n\
#62=IFCRELAGGREGATES('0Rel0000000000000000A3',$,$,$,#41,(#42));\n#63=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel0000000000000000C1',$,$,$,(#50),#42);\n\
ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

/// A map conversion to the projected CRS named `name`, in metres.
fn georef(name: &str, eastings: f64, northings: f64) -> String {
    format!(
        "#90=IFCPROJECTEDCRS('{name}',$,$,$,$,$,#91);\n#91=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#92=IFCMAPCONVERSION(#5,#90,{eastings:.1},{northings:.1},0.,1.,0.,1.);"
    )
}

/// The export and its `Footprint` column `crs` (present, possibly `null`).
fn export(ifc: &str) -> (GeoParquetExport, Value) {
    let export = export_geoparquet(ifc.as_bytes()).expect("geoparquet export");
    assert_eq!(export.elements, 1, "the wall has a footprint");
    // Through a file: `std::fs::File` is the ChunkReader this crate's
    // dependency set has.
    static N: AtomicUsize = AtomicUsize::new(0);
    let path = std::env::temp_dir().join(format!(
        "ifc-lite-geoparquet-crs-{}-{}.parquet",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::write(&path, &export.parquet).unwrap();
    let reader = SerializedFileReader::new(std::fs::File::open(&path).unwrap()).unwrap();
    let geo = reader
        .metadata()
        .file_metadata()
        .key_value_metadata()
        .and_then(|kv| kv.iter().find(|e| e.key == "geo").and_then(|e| e.value.clone()))
        .expect("geo key");
    drop(reader);
    let _ = std::fs::remove_file(&path);
    let geo: Value = serde_json::from_str(&geo).unwrap();
    let crs = geo["columns"]["Footprint"].get("crs").cloned().expect("crs present: an omitted crs means OGC:CRS84");
    (export, crs)
}

/// PROJ's definition of `EPSG:<code>`, from the committed pyproj snapshot.
fn snapshot(code: u32) -> Value {
    let all: Value = serde_json::from_str(include_str!("fixtures/projjson_snapshots.json")).unwrap();
    all[code.to_string()].clone()
}

/// `a` equals `b` with numbers compared as values (`0` == `0.0`); `a`'s
/// `$schema` is ignored.
fn same(a: &Value, b: &Value, path: &str) {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => assert_eq!(x.as_f64(), y.as_f64(), "{path}"),
        (Value::Object(x), Value::Object(y)) => {
            let keys = |o: &serde_json::Map<String, Value>| {
                o.keys().filter(|k| *k != "$schema").cloned().collect::<std::collections::BTreeSet<_>>()
            };
            assert_eq!(keys(x), keys(y), "{path}");
            for (k, v) in y {
                same(&x[k], v, &format!("{path}.{k}"));
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            assert_eq!(x.len(), y.len(), "{path}");
            for (i, (u, v)) in x.iter().zip(y).enumerate() {
                same(u, v, &format!("{path}[{i}]"));
            }
        }
        _ => assert_eq!(a, b, "{path}"),
    }
}

fn warns_null(export: &GeoParquetExport, why: &str) -> bool {
    export
        .warnings
        .iter()
        .any(|w| w.starts_with("the GeoParquet crs is null (unknown)") && w.ends_with(why))
}

/// Table rows (LV95, North Carolina) and Rust-built UTM CRSs (WGS 84 south,
/// ETRS89, NAD83, and NAD83 24N outside its block) are PROJ's definitions.
#[test]
fn a_definable_crs_is_written_as_projs_projjson() {
    for (code, e, n) in [
        (2056, 2_600_000.0, 1_200_000.0),
        (32119, 600_000.0, 200_000.0),
        (32760, 500_000.0, 5_000_000.0),
        (25832, 500_000.0, 5_500_000.0),
        (26918, 500_000.0, 4_500_000.0),
        (9712, 500_000.0, 1_000_000.0),
    ] {
        let (export, crs) = export(&model(&georef(&format!("EPSG:{code}"), e, n)));
        assert_eq!(export.crs.as_deref(), Some(format!("EPSG:{code}").as_str()));
        assert!(!warns_null(&export, ""), "EPSG:{code}: {:?}", export.warnings);
        let expected = snapshot(code);
        assert!(expected.is_object(), "no snapshot for EPSG:{code}");
        same(&crs, &expected, &format!("EPSG:{code}"));
    }
}

#[test]
fn an_unreferenced_model_has_an_unknown_crs() {
    let (export, crs) = export(&model(""));
    assert!(crs.is_null());
    assert!(export.crs.is_none());
}

#[test]
fn a_compound_crs_is_written_as_unknown() {
    let (export, crs) = export(&model(&georef("EPSG:2056+5728", 2_600_000.0, 1_200_000.0)));
    assert!(crs.is_null(), "compound: null, not the horizontal part");
    assert_eq!(export.crs.as_deref(), Some("EPSG:2056"));
    assert!(warns_null(&export, "it is compound"), "{:?}", export.warnings);
}

#[test]
fn a_code_without_a_bundled_definition_is_written_as_unknown() {
    // ETRS89-extended / LAEA Europe: resolved, but not bundled.
    let (export, crs) = export(&model(&georef("EPSG:3035", 4_000_000.0, 3_000_000.0)));
    assert!(crs.is_null());
    assert_eq!(export.crs.as_deref(), Some("EPSG:3035"));
    assert!(warns_null(&export, "no PROJJSON definition for it"), "{:?}", export.warnings);
}
