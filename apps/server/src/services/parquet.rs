// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Parquet serialization for efficient mesh data transfer.
//!
//! Uses columnar format (ara3d BOS-compatible) for dramatically better compression
//! compared to JSON serialization. Typical compression ratios:
//! - JSON: ~30KB per mesh with ~500 vertices
//! - Parquet: ~2KB per mesh (15x smaller)

use crate::services::parquet_chunked::{ChunkedBuf, FillBudget};
use crate::services::parquet_layout::{ParquetLayout, StreamShapes};
use crate::services::parquet_mesh_tables::build_mesh_tables;
use crate::services::parquet_schema::{index_schema, mesh_schema, vertex_schema};
use crate::services::parquet_shape_plan::ShapePlan;
use crate::services::parquet_stream_shapes::{PlannedBatch, StreamShapePlanner};
use crate::types::MeshData;
use arrow::datatypes::{DataType, Schema};
use arrow::record_batch::RecordBatch;
use bytes::Bytes;
use parquet::arrow::ArrowWriter;
use parquet::basic::Compression;
use parquet::file::properties::WriterProperties;
use parquet::schema::types::ColumnPath;
use std::io::Cursor;
use std::sync::Arc;
use thiserror::Error;

/// Errors during Parquet serialization.
#[derive(Debug, Error)]
pub enum ParquetError {
    #[error("Format overflow: {0}")]
    Overflow(String),
    #[error("Arrow error: {0}")]
    Arrow(#[from] arrow::error::ArrowError),
    #[error("Parquet error: {0}")]
    Parquet(#[from] parquet::errors::ParquetError),
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
}

/// Serialize mesh data to Parquet format.
///
/// Creates a single Parquet file with multiple row groups:
/// 1. Mesh metadata (ExpressId, IfcType, offsets, colors)
/// 2. Vertex data (X, Y, Z, NormalX, NormalY, NormalZ) - columnar
/// 3. Index data (I0, I1, I2) - columnar triangles
///
/// This format is compatible with ara3d BOS and provides excellent compression
/// for geometry data through columnar storage and dictionary encoding.
///
/// Test-only (`#[cfg(test)]`), like `StreamingParquetCacheWriter::finish`:
/// the parse route takes the outer-framed body from
/// [`serialize_combined_for_layout`], so no production caller needs the bare
/// inner blob. The tests use it as the reference inner blob.
#[cfg(test)]
pub fn serialize_to_parquet(meshes: &[MeshData]) -> Result<Bytes, ParquetError> {
    serialize_with_plan(meshes, &ShapePlan::Identity, ParquetLayout::Flat)
}

/// Serialize one batch under the layout the client asked for, sharing nothing.
///
/// The batch-local streaming route's per-batch blobs: `SharedShapes` here
/// means only that the mesh table carries identity `rot0..rot8`, since each
/// blob must decode on its own. Sharing across batches is the cross-batch
/// stream's, planned by `parquet_stream_shapes::StreamShapePlanner` (#5407).
pub fn serialize_batch_with_layout(
    meshes: &[MeshData],
    layout: ParquetLayout,
) -> Result<Bytes, ParquetError> {
    serialize_with_plan(meshes, &ShapePlan::Identity, layout)
}

/// Serialize mesh data with rotation-aware shape sharing (issue #3888). Same
/// tables and framing as [`serialize_to_parquet`]; see `mesh_schema()` in
/// `services::parquet_schema` for what the layout means on the wire.
///
/// Test-only for the same reason as [`serialize_to_parquet`].
#[cfg(test)]
pub fn serialize_to_parquet_shared_shapes(meshes: &[MeshData]) -> Result<Bytes, ParquetError> {
    serialize_with_plan(
        meshes,
        &ShapePlan::shared_shapes(meshes, None),
        ParquetLayout::SharedShapes,
    )
}

/// The whole-model body of `POST /api/v1/parse/parquet` under the layout the
/// client asked for, already in the outer `[geo_len][geo_bytes][data_model_len=0]`
/// framing. Only `SharedShapes` runs the shape-sharing planner; a default
/// request gets the pre-#3888 bytes (#3888). Framed by
/// `frame_combined_sections`, which guards the outer length (it can pass
/// `u32::MAX` while every section passes) and writes both frames in one
/// allocation.
pub(crate) fn serialize_combined_for_layout(
    meshes: &[MeshData],
    layout: ParquetLayout,
    baked_basis: Option<&ifc_lite_geometry::Matrix4<f64>>,
) -> Result<Bytes, ParquetError> {
    let plan = match layout {
        ParquetLayout::SharedShapes => ShapePlan::shared_shapes(meshes, baked_basis),
        ParquetLayout::Flat => ShapePlan::Identity,
    };
    let (mesh, vertex, index) = write_sections(meshes, &plan, layout)?;
    frame_combined_sections([&[&mesh], &[&vertex], &[&index]])
}

fn serialize_with_plan(
    meshes: &[MeshData],
    plan: &ShapePlan,
    layout: ParquetLayout,
) -> Result<Bytes, ParquetError> {
    // Format: [mesh_parquet_len:u32][mesh_parquet][vertex_parquet_len:u32][vertex_parquet][index_parquet_len:u32][index_parquet]
    let (mesh, vertex, index) = write_sections(meshes, plan, layout)?;
    frame_sections(&mesh, &vertex, &index)
}

/// The mesh, vertex and index Parquet buffers, in wire order.
type Sections = (Vec<u8>, Vec<u8>, Vec<u8>);

/// The mesh, vertex and index tables, each written as its own Parquet buffer.
fn write_sections(meshes: &[MeshData], plan: &ShapePlan, layout: ParquetLayout) -> Result<Sections, ParquetError> {
    let (mesh_batch, vertex_batch, index_batch) = build_mesh_tables(meshes, plan, layout, 0, 0)?;
    Ok((
        write_parquet_buffer(&mesh_batch)?,
        write_parquet_buffer(&vertex_batch)?,
        write_parquet_buffer(&index_batch)?,
    ))
}

/// Fail loud instead of silently truncating a wire-format `u32` length
/// prefix when a section exceeds 4 GiB.
///
/// `pub(crate)` so `parquet_optimized`'s length-prefixed sections (the same
/// `[len:u32][bytes]` wire shape) can share this guard instead of growing an
/// unguarded sibling copy of the cast.
pub(crate) fn check_u32_len(name: &str, len: usize) -> Result<(), ParquetError> {
    if u32::try_from(len).is_err() {
        return Err(ParquetError::Overflow(format!(
            "{name} section is {len} bytes, over the u32 wire-format limit"
        )));
    }
    Ok(())
}

/// Assemble the three Parquet buffers into the length-prefixed section layout
/// shared by the whole-model serializer and the incremental cache writer.
/// Section lengths are u32 on the wire; fail loud instead of truncating a
/// section over 4 GiB into a silently corrupt blob.
pub(super) fn frame_sections(mesh: &[u8], vertex: &[u8], index: &[u8]) -> Result<Bytes, ParquetError> {
    check_u32_len("mesh", mesh.len())?;
    check_u32_len("vertex", vertex.len())?;
    check_u32_len("index", index.len())?;
    let mut output = Vec::with_capacity(12 + mesh.len() + vertex.len() + index.len());
    output.extend_from_slice(&(mesh.len() as u32).to_le_bytes());
    output.extend_from_slice(mesh);
    output.extend_from_slice(&(vertex.len() as u32).to_le_bytes());
    output.extend_from_slice(vertex);
    output.extend_from_slice(&(index.len() as u32).to_le_bytes());
    output.extend_from_slice(index);
    Ok(Bytes::from(output))
}

/// Assemble the three Parquet buffers directly into the OUTER combined
/// framing the parse endpoints wrap the geometry blob in:
/// `[geo_len:u32][geo_bytes][data_model_len=0:u32]`, where `geo_bytes` is
/// exactly `frame_sections`'s `[mesh_len][mesh][vertex_len][vertex][index_len][index]`
/// layout. Endpoints that don't attach a data model inline (the streamed
/// cache fill) previously called `frame_sections` for the inner blob and then
/// copied that whole blob a second time into an outer `Vec` to add the
/// `[geo_len]...[dm_len=0]` wrapper. Writing both frames into one
/// pre-sized allocation skips that second copy; the resulting bytes are
/// identical to the old two-copy path.
fn frame_combined_sections(sections: [&[&[u8]]; 3]) -> Result<Bytes, ParquetError> {
    let lens = sections.map(|pieces| pieces.iter().map(|piece| piece.len()).sum::<usize>());
    for (name, len) in ["mesh", "vertex", "index"].into_iter().zip(lens) {
        check_u32_len(name, len)?;
    }
    let inner_len = 12 + lens.iter().sum::<usize>();
    check_u32_len("geometry", inner_len)?;
    let mut output = Vec::with_capacity(4 + inner_len + 4);
    output.extend_from_slice(&(inner_len as u32).to_le_bytes());
    for (pieces, len) in sections.into_iter().zip(lens) {
        output.extend_from_slice(&(len as u32).to_le_bytes());
        pieces.iter().for_each(|piece| output.extend_from_slice(piece));
    }
    output.extend_from_slice(&0u32.to_le_bytes());
    Ok(Bytes::from(output))
}

/// Incremental whole-model cache writer for the streaming endpoint: each
/// batch's columns are appended as one Parquet row group per table, so no
/// `MeshData` has to be retained past the batch that produced it (previously
/// the endpoint kept a FULL second copy of the model's meshes just to
/// re-serialize them at Complete). The mesh-table `vertex_start`/`index_start`
/// columns carry GLOBAL offsets (whole-model), matching what the one-shot
/// `serialize_to_parquet` emits for the cached fast-path replay.
pub struct StreamingParquetCacheWriter {
    /// Whole-stream offsets for [`Self::append`]'s unshared batches. A
    /// cross-batch stream plans with its own planner and hands the result to
    /// [`Self::append_planned`], so this one is then never advanced.
    planner: StreamShapePlanner,
    mesh_w: ArrowWriter<ChunkedBuf>,
    vert_w: ArrowWriter<ChunkedBuf>,
    idx_w: ArrowWriter<ChunkedBuf>,
    /// What the three tables may allocate together, footers included.
    budget: Arc<FillBudget>,
    mesh_count: usize,
}

impl StreamingParquetCacheWriter {
    /// A writer with no budget.
    #[cfg(test)]
    pub fn new(layout: ParquetLayout) -> Result<Self, ParquetError> {
        Self::within(layout, u64::MAX)
    }

    /// A writer whose tables may allocate `cap` bytes together: past it a
    /// write fails ([`Self::past_cap`]) and the fill is to be dropped.
    pub fn within(layout: ParquetLayout, cap: u64) -> Result<Self, ParquetError> {
        let budget = FillBudget::new(cap);
        let writer = |schema: Arc<Schema>| -> Result<ArrowWriter<ChunkedBuf>, ParquetError> {
            // One `append` must produce exactly ONE row group per table, or
            // the cached blob loses the batch boundaries
            // `parquet_replay_batches` recovers on a cache hit (#3895):
            // arrow-rs otherwise splits a `write` at 1,048,576 rows, which the
            // vertex table crosses on large models. `append` flushes per batch.
            let props = writer_props(&schema)
                .into_builder()
                .set_max_row_group_row_count(None)
                .build();
            Ok(ArrowWriter::try_new(ChunkedBuf::new(budget.clone()), schema, Some(props))?)
        };
        Ok(Self {
            planner: StreamShapePlanner::new(layout, StreamShapes::BatchLocal),
            mesh_w: writer(mesh_schema(layout.has_rotation()))?,
            vert_w: writer(vertex_schema())?,
            idx_w: writer(index_schema())?,
            budget,
            mesh_count: 0,
        })
    }

    /// Append one batch, every mesh with its own geometry, as one row group
    /// per table at whole-stream offsets. The meshes can be dropped by the
    /// caller afterwards.
    pub fn append(&mut self, meshes: &[MeshData]) -> Result<(), ParquetError> {
        if meshes.is_empty() {
            return Ok(());
        }
        let batch = self.planner.plan(meshes, None)?;
        self.append_planned(&batch)
    }

    /// Append a batch some other [`StreamShapePlanner`] already planned (the
    /// cross-batch stream, #5407), as one row group per table. The caller's
    /// planner owns the offsets; the tables are written exactly as planned, so
    /// the cached blob and the client's batch agree on every range.
    pub fn append_planned(&mut self, batch: &PlannedBatch) -> Result<(), ParquetError> {
        if batch.mesh_count() == 0 {
            return Ok(());
        }
        self.mesh_w.write(&batch.mesh)?;
        self.mesh_w.flush()?;
        self.vert_w.write(&batch.vertex)?;
        self.vert_w.flush()?;
        self.idx_w.write(&batch.index)?;
        self.idx_w.flush()?;
        self.mesh_count += batch.mesh_count();
        Ok(())
    }

    /// Total meshes appended so far.
    pub fn mesh_count(&self) -> usize {
        self.mesh_count
    }

    /// The bytes the three tables have allocated. Their buffers grow without
    /// copying ([`ChunkedBuf`]), so this is also the most they have held.
    #[cfg(test)]
    pub fn allocated(&self) -> usize {
        self.budget.used()
    }

    /// Whether a write was refused for passing the budget.
    pub fn past_cap(&self) -> bool {
        self.budget.spent()
    }

    /// Close all three writers and assemble the `[len][mesh][len][vert][len][idx]`
    /// section blob, identical in framing to `serialize_to_parquet`.
    ///
    /// Test-only (`#[cfg(test)]`): no production caller needs the bare inner
    /// blob anymore (the parquet-stream route uses `finish_combined()`), so it
    /// stays out of the production binary. It survives as the direct
    /// counterpart to `serialize_to_parquet` for
    /// `incremental_writer_matches_one_shot_serializer`, which pins the
    /// incremental writer's decode-equivalence independent of the outer frame.
    #[cfg(test)]
    pub fn finish(self) -> Result<Bytes, ParquetError> {
        let mesh = self.mesh_w.into_inner()?.into_vec();
        let vertex = self.vert_w.into_inner()?.into_vec();
        let index = self.idx_w.into_inner()?.into_vec();
        frame_sections(&mesh, &vertex, &index)
    }

    /// Close all three writers and assemble the OUTER combined
    /// `[geo_len][geo_bytes][data_model_len=0]` blob the parquet-stream route
    /// caches, in one allocation. Equivalent to wrapping `finish()`'s output
    /// with the route's `[geo_len]...[dm_len=0]` framing, but without
    /// copying the inner geometry blob a second time to do it. The footers
    /// are written within the budget, and the blob is copied straight from
    /// the tables' chunks, so the finish holds at most twice the budget.
    /// `None`: the footers passed the budget.
    pub fn finish_combined(self) -> Result<Option<Bytes>, ParquetError> {
        let [mesh, vertex, index] = [self.mesh_w, self.vert_w, self.idx_w].map(ArrowWriter::into_inner);
        if self.budget.spent() {
            return Ok(None);
        }
        let tables = [mesh?, vertex?, index?];
        let pieces = tables.each_ref().map(|t| t.chunks().collect::<Vec<_>>());
        frame_combined_sections(pieces.each_ref().map(Vec::as_slice)).map(Some)
    }
}

/// Write a RecordBatch to a Parquet buffer with LZ4 compression.
/// Dictionary encoding is disabled for numeric columns (floats, integers) as they
/// have high entropy and dictionary encoding provides no benefit while adding significant overhead.
pub(super) fn write_parquet_buffer(batch: &RecordBatch) -> Result<Vec<u8>, ParquetError> {
    let mut buffer = Vec::new();
    let cursor = Cursor::new(&mut buffer);
    let props = writer_props(&batch.schema());
    let mut writer = ArrowWriter::try_new(cursor, batch.schema(), Some(props))?;
    writer.write(batch)?;
    writer.close()?;

    Ok(buffer)
}

/// Writer properties shared by the one-shot and incremental writers: LZ4, and
/// dictionary encoding disabled for numeric columns (high-entropy vertex data
/// gains nothing from a dictionary while paying significant overhead).
///
/// `rot0..rot8` are the exception, and the reason is the justification above
/// read backwards. They are the LOWEST-entropy columns in the schema: identity
/// on every row of an identity-plan payload (every streamed batch, and every
/// v6 model with nothing to share), and one of a handful of distinct values on
/// a shared one. Dictionary plus RLE is exactly what that shape is for, where
/// the numeric opt-out would write nine plain f32 per row -- 3.6 MB per 100k
/// rows handed to the compressor for a column with one value in it.
fn writer_props(schema: &Schema) -> WriterProperties {
    let mut props_builder = WriterProperties::builder()
        .set_compression(Compression::LZ4_RAW)
        .set_dictionary_enabled(true); // Default: enabled for strings

    for field in schema.fields() {
        let is_numeric = matches!(
            field.data_type(),
            DataType::Float32
                | DataType::Float64
                | DataType::UInt32
                | DataType::UInt64
                | DataType::Int32
                | DataType::Int64
        ) && !field.name().starts_with("rot");

        if is_numeric {
            props_builder = props_builder
                .set_column_dictionary_enabled(ColumnPath::from(field.name().as_str()), false);
        }
    }

    props_builder.build()
}

// The unit tests live in the ratchet-exempt sibling file `parquet_tests.rs`
// (kept out of this module to stay under the module-size budget). `#[path]`
// points at the sibling while it remains a child module, so `use super::*`
// still reaches this file's private helpers.
#[cfg(test)]
#[path = "parquet_tests.rs"]
mod parquet_tests;
