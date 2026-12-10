// SPDX-License-Identifier: MPL-2.0
//! ara3d **BOS** (.bos) exporter — a ZIP of Apache Parquet tables. Ports
//! `packages/export/src/parquet-exporter.ts` (BIM Open Schema): Entities / Properties /
//! Quantities + optional geometry (VertexBuffer / IndexBuffer / Meshes) + Metadata.json.
//!
//! **Known gap vs. the TS twin (unverified whether intentional):** on the same
//! fixture (`tests/models/ara3d/duplex.ifc`), `ParquetExporter.exportBOS()` in
//! `packages/export/src/parquet-exporter.ts` additionally writes
//! `Relationships.parquet`, `Strings.parquet`, and — when the source store carries
//! one — `SpatialHierarchy.parquet`. Those three tables are not produced here, so
//! a `.bos` archive produced through the CLI/native path (this file) is missing
//! relationship, string-dedup, and spatial-hierarchy data that a browser export of
//! the identical model would contain. See `duplex_exports_valid_bos` (in `parquet_bos_tests.rs`), which
//! asserts the current (narrower) table set explicitly so this gap can't widen
//! further without a test failure.
//!
//! Feature `parquet-bos` (off by default, uncompressed Parquet so it builds for wasm32):
//! its own wasm payload (`rust/geoparquet-wasm`) carries it, the default engine never does.

use std::io::Write;
use std::sync::Arc;

use arrow::array::{ArrayRef, BooleanArray, Float32Array, StringArray, UInt32Array};
use arrow::datatypes::Schema;
use arrow::record_batch::RecordBatch;
use parquet::arrow::ArrowWriter;
use parquet::file::metadata::KeyValue;
use parquet::file::properties::WriterProperties;
use serde_json::json;
use zip::write::SimpleFileOptions;
use zip::CompressionMethod;

use ifc_lite_processing::{process, MeshData, ProcessingRequest};

use crate::error::ExportError;
use crate::model::{build_export_model, fmt_num, ExportModel};

#[path = "parquet_bos_footprints.rs"]
mod footprints;
#[path = "parquet_bos_geoparquet.rs"]
mod geoparquet;
pub use geoparquet::{export_geoparquet, GeoParquetExport};

/// Wrap a downstream encoder error (Arrow/Parquet/zip/serde_json) as
/// [`ExportError::Serialization`], tagged with the stage that failed.
fn ser_err<E: std::fmt::Display>(stage: &'static str) -> impl FnOnce(E) -> ExportError {
    move |e| ExportError::Serialization { stage, detail: e.to_string() }
}

/// Options for BOS export.
pub struct ParquetBosOptions {
    /// Opt into material-layer wall slicing; default false.
    pub layer_slicing: bool,
    /// Include the geometry tables (VertexBuffer / IndexBuffer / Meshes).
    pub include_geometry: bool,
}

impl Default for ParquetBosOptions {
    fn default() -> Self {
        Self {
            layer_slicing: false,
            include_geometry: true,
        }
    }
}

fn str_col(vals: Vec<Option<String>>) -> ArrayRef {
    Arc::new(StringArray::from(vals)) as ArrayRef
}

/// Serialize one RecordBatch to Parquet bytes.
fn to_parquet(batch: &RecordBatch) -> Result<Vec<u8>, ExportError> {
    to_parquet_with(batch, None)
}

/// [`to_parquet`] with writer properties (file key-value metadata).
fn to_parquet_with(batch: &RecordBatch, props: Option<WriterProperties>) -> Result<Vec<u8>, ExportError> {
    let mut buf: Vec<u8> = Vec::new();
    {
        let mut writer = ArrowWriter::try_new(&mut buf, batch.schema(), props)
            .map_err(ser_err("arrow writer"))?;
        writer.write(batch).map_err(ser_err("write parquet batch"))?;
        writer.close().map_err(ser_err("close parquet"))?;
    }
    Ok(buf)
}

fn entities_table(model: &ExportModel, footprints: Option<&footprints::Footprints>) -> Result<Vec<u8>, ExportError> {
    let n = model.entities.len();
    let mut express = Vec::with_capacity(n);
    let mut global = Vec::with_capacity(n);
    let mut name = Vec::with_capacity(n);
    let mut desc = Vec::with_capacity(n);
    let mut ty = Vec::with_capacity(n);
    let mut otype = Vec::with_capacity(n);
    let mut has_geom = Vec::with_capacity(n);
    for e in &model.entities {
        express.push(e.express_id);
        global.push(e.global_id.clone());
        name.push(e.name.clone());
        desc.push(e.description.clone());
        ty.push(Some(e.ifc_type.clone()));
        otype.push(e.object_type.clone());
        has_geom.push(e.has_geometry);
    }
    let batch = RecordBatch::try_from_iter(vec![
        ("ExpressId", Arc::new(UInt32Array::from(express)) as ArrayRef),
        ("GlobalId", str_col(global)),
        ("Name", str_col(name)),
        ("Description", str_col(desc)),
        ("Type", str_col(ty)),
        ("ObjectType", str_col(otype)),
        ("HasGeometry", Arc::new(BooleanArray::from(has_geom)) as ArrayRef),
    ])
    .map_err(ser_err("entities batch"))?;
    let Some(footprints) = footprints else { return to_parquet(&batch) };

    // Appended after the BOS columns, so readers that select by name or
    // position see the table they always did.
    let (extra, geo) = footprints.columns(model.entities.iter().map(|e| e.express_id))?;
    let mut fields: Vec<_> = batch.schema().fields().iter().cloned().collect();
    let mut columns = batch.columns().to_vec();
    for (field, column) in extra {
        fields.push(Arc::new(field));
        columns.push(column);
    }
    let batch = RecordBatch::try_new(Arc::new(Schema::new(fields)), columns).map_err(ser_err("entities footprint batch"))?;
    let props = WriterProperties::builder().set_key_value_metadata(Some(vec![KeyValue::new("geo".to_string(), geo)])).build();
    to_parquet_with(&batch, Some(props))
}

fn properties_table(model: &ExportModel) -> Result<Vec<u8>, ExportError> {
    let mut entity = Vec::new();
    let mut pset = Vec::new();
    let mut prop = Vec::new();
    let mut ptype = Vec::new();
    let mut value = Vec::new();
    for e in &model.entities {
        for ps in &e.property_sets {
            for p in &ps.properties {
                entity.push(e.express_id);
                pset.push(Some(ps.name.clone()));
                prop.push(Some(p.name.clone()));
                ptype.push(Some(p.value_type.clone()));
                value.push(Some(p.value.clone()));
            }
        }
    }
    let batch = RecordBatch::try_from_iter(vec![
        ("EntityId", Arc::new(UInt32Array::from(entity)) as ArrayRef),
        ("PsetName", str_col(pset)),
        ("PropName", str_col(prop)),
        ("PropType", str_col(ptype)),
        ("ValueString", str_col(value)),
    ])
    .map_err(ser_err("properties batch"))?;
    to_parquet(&batch)
}

fn quantities_table(model: &ExportModel) -> Result<Vec<u8>, ExportError> {
    let mut entity = Vec::new();
    let mut qset = Vec::new();
    let mut qname = Vec::new();
    let mut qtype = Vec::new();
    let mut value = Vec::new();
    for e in &model.entities {
        for qs in &e.quantity_sets {
            for q in &qs.quantities {
                entity.push(e.express_id);
                qset.push(Some(qs.name.clone()));
                qname.push(Some(q.name.clone()));
                qtype.push(Some(format!("IfcQuantity{}", q.kind)));
                value.push(Some(fmt_num(q.value)));
            }
        }
    }
    let batch = RecordBatch::try_from_iter(vec![
        ("EntityId", Arc::new(UInt32Array::from(entity)) as ArrayRef),
        ("QsetName", str_col(qset)),
        ("QuantityName", str_col(qname)),
        ("QuantityType", str_col(qtype)),
        ("Value", str_col(value)),
    ])
    .map_err(ser_err("quantities batch"))?;
    to_parquet(&batch)
}

/// (vertex_table, index_table, mesh_table, vertex_count, triangle_count) parquet bytes.
type GeometryTables = (Vec<u8>, Vec<u8>, Vec<u8>, usize, usize);

/// The three geometry tables over an already-meshed model.
///
/// Layout contract, shared with the TypeScript twin (`writeVertexBuffer` /
/// `writeIndexBuffer` / `writeMeshes` in `parquet-exporter.ts`) and with the
/// upstream BOS geometry schema (`spec/BimGeometry.cs` in
/// ara3d/bim-open-schema), which a reader of either file relies on:
///
/// - `VertexBuffer` is every kept mesh's vertices concatenated, one row per
///   vertex, position (origin folded in, in f64, then cast) and normal. The
///   columns are f32, so positions stay in the frame the pipeline baked in,
///   where they are small: IFC world at 2,600 km would quantise to 0.25 m.
///   `Metadata.json` carries that frame's f64 `worldTransform` (#7684).
/// - `IndexBuffer` is one row per TRIANGLE (`Index0..2`), and the values are
///   MESH-LOCAL vertex indices. Upstream: "Local mesh face-corner indices. If
///   you use the single shared vertex buffer you need to add the mesh vertex
///   offsets." That is what `Meshes.VertexStart` is for.
/// - `Meshes.IndexStart` / `IndexCount` count SCALAR indices (face corners),
///   the unit upstream's `MeshIndexOffset` uses and the unit the twin writes,
///   while the table they address holds triangles: a reader slices
///   `IndexBuffer[IndexStart/3 .. (IndexStart+IndexCount)/3]`. Pinned by
///   `parquet_bos_tests::meshes_table_joins_the_index_and_vertex_tables`,
///   the same join the twin's `parquet-geometry.test.ts` reads.
///
/// A mesh is kept whole or not at all: one with `normals.len() !=
/// positions.len()` is skipped (as `gltf.rs`'s visibility filter skips it), so
/// the position and normal columns stay row-aligned, and so is one with a
/// non-finite origin, position or normal (the gate OBJ and USD apply), which
/// would otherwise be written straight into the columns.
fn geometry_tables_from_meshes(meshes: &[MeshData]) -> Result<GeometryTables, ExportError> {
    let mut x = Vec::new();
    let mut y = Vec::new();
    let mut z = Vec::new();
    let mut nx = Vec::new();
    let mut ny = Vec::new();
    let mut nz = Vec::new();
    let mut i0 = Vec::new();
    let mut i1 = Vec::new();
    let mut i2 = Vec::new();
    let mut mesh_express = Vec::new();
    let mut vstart = Vec::new();
    let mut vcount = Vec::new();
    let mut istart = Vec::new();
    let mut icount = Vec::new();

    let mut vertex_offset: u32 = 0;
    let mut index_offset: u32 = 0;
    for mesh in meshes {
        if !crate::mesh_input::is_exportable(mesh) || mesh.normals.len() != mesh.positions.len() {
            continue;
        }
        let nverts = (mesh.positions.len() / 3) as u32;
        let [ox, oy, oz] = mesh.origin;
        for v in mesh.positions.chunks_exact(3) {
            // One rounding: the add in f64, then the column's f32.
            x.push((v[0] as f64 + ox) as f32);
            y.push((v[1] as f64 + oy) as f32);
            z.push((v[2] as f64 + oz) as f32);
        }
        for nrm in mesh.normals.chunks_exact(3) {
            nx.push(nrm[0]);
            ny.push(nrm[1]);
            nz.push(nrm[2]);
        }
        for tri in mesh.indices.chunks_exact(3) {
            i0.push(tri[0]);
            i1.push(tri[1]);
            i2.push(tri[2]);
        }
        mesh_express.push(mesh.express_id);
        vstart.push(vertex_offset);
        vcount.push(nverts);
        istart.push(index_offset);
        icount.push(mesh.indices.len() as u32);
        vertex_offset += nverts;
        index_offset += mesh.indices.len() as u32;
    }

    let vcount_total = x.len();
    let tricount_total = i0.len();

    let vbatch = RecordBatch::try_from_iter(vec![
        ("X", Arc::new(Float32Array::from(x)) as ArrayRef),
        ("Y", Arc::new(Float32Array::from(y)) as ArrayRef),
        ("Z", Arc::new(Float32Array::from(z)) as ArrayRef),
        ("NormalX", Arc::new(Float32Array::from(nx)) as ArrayRef),
        ("NormalY", Arc::new(Float32Array::from(ny)) as ArrayRef),
        ("NormalZ", Arc::new(Float32Array::from(nz)) as ArrayRef),
    ])
    .map_err(ser_err("vertex batch"))?;

    let ibatch = RecordBatch::try_from_iter(vec![
        ("Index0", Arc::new(UInt32Array::from(i0)) as ArrayRef),
        ("Index1", Arc::new(UInt32Array::from(i1)) as ArrayRef),
        ("Index2", Arc::new(UInt32Array::from(i2)) as ArrayRef),
    ])
    .map_err(ser_err("index batch"))?;

    let mbatch = RecordBatch::try_from_iter(vec![
        ("ExpressId", Arc::new(UInt32Array::from(mesh_express)) as ArrayRef),
        ("VertexStart", Arc::new(UInt32Array::from(vstart)) as ArrayRef),
        ("VertexCount", Arc::new(UInt32Array::from(vcount)) as ArrayRef),
        ("IndexStart", Arc::new(UInt32Array::from(istart)) as ArrayRef),
        ("IndexCount", Arc::new(UInt32Array::from(icount)) as ArrayRef),
    ])
    .map_err(ser_err("mesh batch"))?;

    Ok((
        to_parquet(&vbatch)?,
        to_parquet(&ibatch)?,
        to_parquet(&mbatch)?,
        vcount_total,
        tricount_total,
    ))
}

/// Export the model + geometry as a `.bos` archive (ZIP of Parquet tables).
///
/// Returns [`ExportError::Serialization`] if any downstream encoder (Arrow
/// writer, Parquet writer, zip container, or the metadata JSON serializer)
/// rejects the data — no encoder failure here panics the caller.
pub fn export_bos(content: &[u8], opts: &ParquetBosOptions) -> Result<Vec<u8>, ExportError> {
    write_bos(content, opts, false)
}

/// [`export_bos`] plus the GeoParquet `Footprint` (WKB) and `FootprintBbox`
/// columns on `Entities.parquet`, in map coordinates when the model is
/// georeferenced; `Metadata.json` gains a `footprints` entry with the CRS.
/// A separate entry point rather than an option field, which would break
/// struct-literal construction of [`ParquetBosOptions`].
pub fn export_bos_with_footprints(content: &[u8], opts: &ParquetBosOptions) -> Result<Vec<u8>, ExportError> {
    write_bos(content, opts, true)
}

fn write_bos(content: &[u8], opts: &ParquetBosOptions, with_footprints: bool) -> Result<Vec<u8>, ExportError> {
    let model = build_export_model(content);
    let run = || process(content, &ProcessingRequest::full_pass().layer_slicing(opts.layer_slicing), &mut ());
    // Footprints need the meshes before Entities is written, and share the
    // pass with the mesh tables. Without them the pass runs after the
    // property tables, so no geometry is held while those encode.
    let mut pass = with_footprints.then(run);
    let footprints =
        pass.as_ref().map(|r| footprints::Footprints::build(content, &r.meshes, r.frame, model.entities.iter().map(|e| e.express_id)));
    pass = pass.filter(|_| opts.include_geometry);

    let cursor = std::io::Cursor::new(Vec::new());
    let mut zip = zip::ZipWriter::new(cursor);
    let file_opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    let add = |zip: &mut zip::ZipWriter<std::io::Cursor<Vec<u8>>>,
               name: &str,
               bytes: &[u8]|
     -> Result<(), ExportError> {
        zip.start_file(name, file_opts).map_err(ser_err("zip start_file"))?;
        zip.write_all(bytes).map_err(ser_err("zip write"))?;
        Ok(())
    };

    add(&mut zip, "Entities.parquet", &entities_table(&model, footprints.as_ref())?)?;
    add(&mut zip, "Properties.parquet", &properties_table(&model)?)?;
    add(&mut zip, "Quantities.parquet", &quantities_table(&model)?)?;

    let (mut vcount, mut tricount, mut frame) = (0usize, 0usize, None);
    if opts.include_geometry {
        let result = pass.take().unwrap_or_else(run);
        let (vb, ib, mb, vc, tc) = geometry_tables_from_meshes(&result.meshes)?;
        let baked_in = result.frame;
        drop(result);
        add(&mut zip, "VertexBuffer.parquet", &vb)?;
        add(&mut zip, "IndexBuffer.parquet", &ib)?;
        add(&mut zip, "Meshes.parquet", &mb)?;
        vcount = vc;
        tricount = tc;
        frame = Some(baked_in);
    }

    let mut meta = json!({
        "format": "ara3d-bos",
        "generator": "IFC-Lite",
        "entityCount": model.entities.len(),
        "vertexCount": vcount,
        "triangleCount": tricount,
        "tables": if opts.include_geometry {
            json!(["Entities", "Properties", "Quantities", "VertexBuffer", "IndexBuffer", "Meshes"])
        } else {
            json!(["Entities", "Properties", "Quantities"])
        },
    });
    if let Some(frame) = frame {
        // The vertex columns are in the baked frame; this is the way back to
        // IFC world (Z-up, metres): `world = M · [x, y, z, 1]`, M column-major
        // and f64, the same restore the GLB root and the USD `/World` carry.
        meta["meshCoordinateSpace"] = json!(frame.coordinate_space());
        meta["worldTransform"] = json!(frame.world_matrix());
    }
    if let Some(footprints) = &footprints {
        meta["footprints"] = footprints.summary();
    }
    let meta_bytes = serde_json::to_string_pretty(&meta).map_err(ser_err("metadata json"))?;
    add(&mut zip, "Metadata.json", meta_bytes.as_bytes())?;

    let zipped = zip.finish().map_err(ser_err("zip finish"))?;
    Ok(zipped.into_inner())
}

#[cfg(test)]
#[path = "parquet_bos_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "parquet_bos_footprints_tests.rs"]
mod footprints_tests;
