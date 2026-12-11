// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Finite local-source preparation pilot. No remote fetching or coverage claims.
pub mod footprint_service;
pub mod elevation;
pub mod elevation_catalog;
pub mod ops;
mod cli;
mod footprints;
mod durable;
mod index;
mod preparation;
mod reader;

pub use cli::run_local_pilot;

pub async fn run_cli(args: &[String]) -> anyhow::Result<bool> {
    if elevation_catalog::run_cli(args).await.map_err(anyhow::Error::msg)? { return Ok(true); }
    if ops::run_ops_cli(args).map_err(anyhow::Error::msg)? { return Ok(true); }
    run_local_pilot(args)
}

pub fn routes_from_env<S: Clone + Send + Sync + 'static>() -> anyhow::Result<axum::Router<S>> {
    let metrics = ops::global_context_metrics();
    let relay = elevation::ElevationRelay::from_env_with_metrics(std::sync::Arc::clone(&metrics)).map_err(anyhow::Error::msg)?;
    if let Some(ref r) = relay {
        let (rev, dig) = r.catalog_meta();
        ops::set_active_catalog_meta(rev, dig);
    }
    let footprints = footprint_service::FootprintService::from_env_with_metrics(metrics).map_err(anyhow::Error::msg)?;
    let elevation_routes = match relay {
        Some(relay) => axum::Router::new()
            .route("/api/context/elevation/{source_id}", axum::routing::get(elevation::range))
            .route("/api/context/elevation/catalog", axum::routing::get(elevation::catalog))
            .with_state(relay),
        None => axum::Router::new(),
    };
    Ok(elevation_routes
        .merge(footprint_service::routes(footprints)))
}

#[cfg(test)]
mod drills_tests;
#[cfg(test)]
mod tests;
