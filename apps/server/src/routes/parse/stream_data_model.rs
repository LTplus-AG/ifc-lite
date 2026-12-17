// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The streamed parse's background data-model fill: the task spawned off the
//! stream, and what its serialization result leaves in the cache. Split out of
//! `parquet_stream.rs` for the module-size rule.

use super::cache_keys::data_model_refusal_key;
use crate::services::parquet_data_model::DataModelParquetError;
use crate::services::cache::DiskCache;
use crate::services::DataModelEntities;
use std::sync::Arc;

/// Where a streamed parse's data model goes: its cache entry, marked
/// in-flight from before the stream starts until the write has resolved
/// (#5129), so `get_data_model` answers 202 rather than 404 meanwhile. The
/// worker extracts the model beside the stream (`services::streaming`).
pub(crate) struct DataModelFill {
    cache: Arc<DiskCache>,
    dm_key: String,
    in_flight: crate::in_flight::InFlightGuard,
    /// The stream's admission, held until the write has resolved: the
    /// data model is in memory until then (#7676, SERVER-8).
    admission: Option<Arc<crate::admission::AdmissionGuard>>,
}

impl DataModelFill {
    /// Mark the entry for `cache_key`'s `entities` variant in flight. Keyed by
    /// the data-model ENTRY the fill writes, as `get_data_model` asks (#6034).
    pub(crate) fn begin(
        state: &crate::AppState,
        cache_key: &str,
        entities: DataModelEntities,
    ) -> Self {
        let dm_key = super::cache_keys::data_model_cache_key(cache_key, entities);
        let in_flight = state.data_model_in_flight.begin(dm_key.clone());
        Self {
            cache: state.cache.clone(),
            dm_key,
            in_flight,
            admission: None,
        }
    }

    /// Hold `admission` until the write has resolved.
    pub(crate) fn holding(self, admission: Option<Arc<crate::admission::AdmissionGuard>>) -> Self {
        Self { admission, ..self }
    }

    /// Write the worker's result, clearing the marker once it has resolved.
    pub(crate) fn store(self, serialized: Result<bytes::Bytes, DataModelParquetError>) {
        tokio::spawn(async move {
            cache_streamed_data_model(&self.cache, &self.dm_key, serialized).await;
            drop((self.in_flight, self.admission));
        });
    }
}

/// Cache a serialized data model under `dm_key`, or record why it was refused
/// so `GET /parse/data-model` answers 400 with the reason instead of a 404
/// (#7675). Any other failure is logged, never dropped.
async fn cache_streamed_data_model(
    cache: &DiskCache,
    dm_key: &str,
    serialized: Result<bytes::Bytes, DataModelParquetError>,
) {
    match serialized {
        Ok(parquet_data) => {
            if let Err(e) = cache.set_bytes(dm_key, &parquet_data).await {
                tracing::error!(error = %e, "Failed to cache data model from stream");
            } else {
                tracing::info!(cache_key = %dm_key, size = parquet_data.len(), "Data model cached from stream");
            }
        }
        Err(DataModelParquetError::Refused(reason)) => {
            tracing::warn!(cache_key = %dm_key, %reason, "Data model refused from stream");
            if let Err(e) = cache.set_bytes(&data_model_refusal_key(dm_key), reason.as_bytes()).await {
                tracing::error!(error = %e, "Failed to record the data model refusal");
            }
        }
        Err(e) => tracing::error!(error = %e, "Failed to serialize data model from stream"),
    }
}
