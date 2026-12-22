// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Service modules for IFC processing and caching.

pub mod axis;
pub mod cache;
pub mod cache_entry;
pub mod cache_expiry;
mod cache_remove;
pub mod data_model;
pub mod parquet;
pub mod parquet_data_model;
mod parquet_instancing;
mod parquet_layout;
pub mod parquet_mesh_tables;
mod parquet_chunked;
mod parquet_shape_plan;
pub mod parquet_stream_shapes;
mod parquet_schema;
mod parquet_vertex_columns;
#[cfg(test)]
mod parquet_test_fixtures;
#[cfg(test)]
mod finish_wire_tests;
pub mod parquet_optimized;
pub mod parquet_replay_batches;
pub mod processor;
pub mod streaming;
pub(crate) mod streaming_pump;
mod worker_stream;

pub use data_model::{
    extract_data_model_with, DataModelEntities, DataModelExtraction, DataModelOptions,
};
/// The baked-vertex frame (#4118) both Parquet routes hand to the collator.
pub(crate) use parquet_instancing::baked_basis_zup;
pub use parquet::{serialize_batch_with_layout, ParquetError, StreamingParquetCacheWriter};
#[cfg(test)]
pub use parquet::serialize_to_parquet;
pub use parquet_layout::{ParquetLayout, StreamShapes};
pub use parquet_data_model::serialize_data_model_to_parquet;
pub use parquet_optimized::{
    serialize_to_parquet_optimized_with_stats, OptimizedStats, VERTEX_MULTIPLIER,
};
pub use processor::OpeningFilterMode;
pub use streaming::process_streaming;
