// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! IFC-Lite Server - High-performance IFC processing server.
//!
//! This server provides a REST API for parsing IFC files and extracting
//! geometry. It supports:
//!
//! - Full synchronous parsing with caching
//! - Streaming Server-Sent Events for progressive rendering
//! - Quick metadata extraction without geometry processing
//!
//! # Endpoints
//!
//! - `GET /api/v1/health` - Health check
//! - `POST /api/v1/parse` - Full parse with all geometry (JSON)
//! - `POST /api/v1/parse/stream` - Streaming parse (SSE)
//! - `POST /api/v1/parse/metadata` - Quick metadata only
//! - `POST /api/v1/parse/parquet` - Full parse with Parquet-encoded geometry (~15x smaller)
//! - `POST /api/v1/parse/parquet/optimized` - ara3d BOS-optimized format (~50x smaller)
//! - `GET /api/v1/parse/symbolic/:cache_key` - 2D symbol stream (IfcAnnotation + IfcGrid) as JSON
//! - `GET /api/v1/cache/:key` - Retrieve cached result
//! - `DELETE /api/v1/cache/:key` - Invalidate every cache entry for the source file a `cache_key` names

// The global allocator (mimalloc, #1623) is `parse_worker::cap_alloc::GLOBAL`.

use anyhow::Context;
use axum::http::{header, HeaderValue, Method};
use axum::{
    extract::DefaultBodyLimit,
    routing::{get, post},
    Router,
};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tower_http::{
    catch_panic::CatchPanicLayer, compression::CompressionLayer, cors::CorsLayer,
    timeout::TimeoutLayer, trace::TraceLayer,
};

mod admission;
mod config;
mod mem_policy;
mod error;
mod in_flight;
mod middleware;
mod panic_strategy;
mod parse_worker;
mod routes;
mod services;
mod write_timeout;
mod types;

/// Slack added on top of `max_file_size_mb` for the raw framework-level body
/// limit — covers multipart boundary/header overhead so the app's own
/// `FileTooLarge` check (clean 413) is what rejects an oversized file, not
/// axum's raw limit (generic 400 `MultipartError`).
const BODY_LIMIT_SLACK_MB: usize = 16;

#[cfg(test)]
mod parity_tests;

#[cfg(test)]
#[path = "cors_tests.rs"]
mod cors_tests;

use config::Config;
use services::cache::DiskCache;

/// Build CORS layer based on configuration.
///
/// If CORS_ORIGINS env var contains "*", allows any origin (use only in development).
/// Otherwise, only allows specified origins.
fn build_cors_layer(config: &Config) -> CorsLayer {
    let is_permissive = config.cors_origins.iter().any(|o| o == "*");

    if is_permissive {
        tracing::warn!("CORS is set to permissive mode - use only in development");
        CorsLayer::permissive()
    } else {
        tracing::info!("CORS configured for origins: {:?}", config.cors_origins);
        let origins: Vec<HeaderValue> = config
            .cors_origins
            .iter()
            .filter_map(|o| o.parse::<HeaderValue>().ok())
            .collect();

        CorsLayer::new()
            .allow_origin(origins)
            .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
            .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION, header::ACCEPT])
            .max_age(Duration::from_secs(3600))
    }
}

/// Startup log level for the memory-admission "gate off" branch in `main`,
/// derived purely from the re-parsed `IFC_MEM_BUDGET_MB` env var (#1547).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LogDecision {
    /// `IFC_MEM_BUDGET_MB=0`: the operator opted out of the memory gate
    /// deliberately. Not a warning-worthy condition.
    Info,
    /// The env var is unset or unparseable AND the memory gate still ended
    /// up off, i.e. auto-detection found no readable ceiling (non-Linux
    /// host or `/proc` unavailable) — a silent OOM-risk degradation.
    Warn,
    /// A positive budget was explicitly requested. `main`'s call site only
    /// reaches `memory_admission_log_level` from inside the
    /// `config.mem_budget_mb == 0` branch, where this variant can never
    /// actually occur (an explicit positive `IFC_MEM_BUDGET_MB` resolves
    /// `config.mem_budget_mb` to that same positive value, see
    /// `mem_policy::resolve_mem_budget_mb`). Kept so the function is total
    /// over its input and independently unit-testable.
    Active,
}

/// Pure decision for [`LogDecision`] from the resolved `IFC_MEM_BUDGET_MB`
/// env var: `None` (unset/unparseable), `Some(0)` (explicit opt-out), or
/// `Some(n)` with `n > 0` (an explicit positive budget).
fn memory_admission_log_level(budget_mb: Option<u64>) -> LogDecision {
    match budget_mb {
        Some(0) => LogDecision::Info,
        Some(_) => LogDecision::Active,
        None => LogDecision::Warn,
    }
}

/// Application state shared across handlers.
#[derive(Clone)]
pub struct AppState {
    pub cache: Arc<DiskCache>,
    pub config: Arc<Config>,
    pub admission: Arc<admission::Admission>,
    /// Cache entries with a background write in flight right now: the data
    /// model (#5129) and the symbolic sidecar (#7676). `get_data_model` and
    /// `get_symbolic` answer 202 only for an entry in this set, and 404 for
    /// everything else they cannot read.
    pub data_model_in_flight: Arc<in_flight::InFlightKeys>,
}

/// Build the application router with all routes and middleware.
///
/// Extracted from `main` so integration tests can exercise the full route
/// table in-process (via `tower`'s `oneshot`) without binding a socket.
// `TimeoutLayer::new` is deprecated in favor of `with_status_code`, but keeping
// the existing default-status behavior here; revisit when tower-http is bumped.
#[allow(deprecated)]
fn build_router(state: AppState) -> Router {
    let config = state.config.clone();

    // Open routes: liveness/info probes are always reachable, even when an
    // API token is configured (so health checks keep working).
    let open_routes = Router::new()
        // Root endpoint - API information
        .route("/", get(routes::health::info))
        // Health check (liveness: static, never load-gated - Railway's
        // healthcheck points here and must not restart the box under load)
        .route("/api/v1/health", get(routes::health::check))
        // Readiness: 503 while the RSS breaker is shedding, so an external
        // balancer can drain the instance without a restart loop.
        .route("/api/v1/ready", get(routes::health::ready));

    // Protected routes: the compute-heavy parse endpoints and cache reads. When
    // `config.api_token` is set these require an `Authorization: Bearer <token>`
    // header; otherwise the layer is a pass-through (see `middleware::auth`).
    let protected_routes = Router::new()
        // Parse endpoints
        .route("/api/v1/parse", post(routes::parse::parse_full))
        .route("/api/v1/parse/stream", post(routes::parse::parse_stream))
        .route(
            "/api/v1/parse/parquet-stream",
            post(routes::parse::parse_parquet_stream),
        )
        .route(
            "/api/v1/parse/metadata",
            post(routes::parse::parse_metadata),
        )
        .route("/api/v1/parse/parquet", post(routes::parse::parse_parquet))
        .route(
            "/api/v1/parse/parquet/optimized",
            post(routes::parse::parse_parquet_optimized),
        )
        .route(
            "/api/v1/parse/data-model/{cache_key}",
            get(routes::parse::get_data_model),
        )
        .route(
            "/api/v1/parse/symbolic/{cache_key}",
            get(routes::parse::get_symbolic),
        )
        // Cache endpoints
        .route(
            "/api/v1/cache/{key}",
            get(routes::cache::get_cached).delete(routes::cache::delete_cached),
        )
        .route("/api/v1/cache/check/{hash}", get(routes::parse::check_cache))
        .route(
            "/api/v1/cache/geometry/{hash}",
            get(routes::parse::get_cached_geometry),
        )
        // Prometheus text metrics (admission gauges + resident memory);
        // registered only when enabled, protected by the same bearer layer.
        .route("/api/v1/metrics", get(routes::metrics::metrics))
        // Optional bearer-token auth (off unless `api_token` is configured).
        .layer(axum::middleware::from_fn_with_state(
            config.clone(),
            middleware::auth::require_bearer_token,
        ));

    open_routes
        .merge(protected_routes)
        // Middleware (applies to all routes below this point)
        // A hard backstop above `max_file_size_mb`, not the limit itself: multipart
        // framing (boundary + field headers) adds a little overhead on top of the
        // file payload, so a raw body limit equal to `max_file_size_mb` trips before
        // `extract_file`'s own check on a file right at the ceiling. That raw-limit
        // rejection surfaces as a generic `MultipartError` -> 400, not the clean
        // `FileTooLarge` -> 413 below. Keep this layer only as defense-in-depth
        // against grossly oversized bodies; the app-level check is the real gate.
        .layer(DefaultBodyLimit::max(
            (config.max_file_size_mb + BODY_LIMIT_SLACK_MB) * 1024 * 1024,
        ))
        // Note: Request decompression handled manually in extract_file() to support multipart
        .layer(TimeoutLayer::new(Duration::from_secs(
            config.request_timeout_secs,
        )))
        // One error body for every route (#5750): wraps the responses no
        // handler writes (extractor rejections, unknown route, wrong method,
        // the timeout above) in the `{"error", "code"}` envelope `ApiError`
        // renders. Outside the timeout so its empty `408` is covered, and
        // INSIDE compression so it only ever reads an uncompressed body.
        .layer(axum::middleware::map_response(
            middleware::error_envelope::envelope_errors,
        ))
        .layer(CompressionLayer::new()) // Compress responses (gzip)
        .layer(TraceLayer::new_for_http())
        .layer(build_cors_layer(&config))
        // Turn any panic that unwinds out of a request handler into a
        // 500 instead of propagating. Combined with the `server-release` profile
        // (`panic = "unwind"`), this contains a malformed-IFC panic to the single
        // offending request rather than crashing the whole server. Requires the
        // `tower-http` `catch-panic` feature and a build profile that unwinds.
        // Its `500` is rendered as the shared error envelope directly, since it
        // sits outside the envelope layer; the panic payload stays in the log.
        .layer(CatchPanicLayer::custom(
            middleware::error_envelope::panic_response,
        ))
        .layer(axum::middleware::from_fn(write_timeout::serialize))
        .with_state(state)
}

fn main() -> anyhow::Result<()> {
    // A parse worker (see `parse_worker`) runs one job and exits, before any
    // of the server's runtime exists.
    if std::env::args().nth(1).as_deref() == Some(parse_worker::WORKER_FLAG) {
        parse_worker::child::worker_main();
    }
    serve()
}

#[tokio::main]
async fn serve() -> anyhow::Result<()> {
    // Build-profile self-check, before anything else starts. The release
    // pipeline runs the SHIPPED binary with this flag to prove it unwinds,
    // because `CatchPanicLayer` below is inert under `panic = "abort"` and
    // nothing about an aborting binary looks wrong until the first malformed
    // upload kills the process for every tenant on it. Under `abort` this
    // call never returns (SIGABRT), which is the failure the CI step reads.
    if std::env::args().skip(1).any(|arg| arg == panic_strategy::SELFTEST_FLAG) {
        if panic_strategy::panic_unwinds() {
            println!("{}", panic_strategy::UNWIND_VERDICT);
            return Ok(());
        }
        anyhow::bail!(
            "panic-strategy: NOT unwind. This binary was built with a non-unwinding \
             panic strategy, so CatchPanicLayer cannot contain a malformed-IFC panic \
             to one request. Build with `--profile server-release`."
        );
    }

    // Initialize logging
    tracing_subscriber::fmt()
        .with_env_filter(
            std::env::var("RUST_LOG")
                .unwrap_or_else(|_| "info,tower_http=debug,ifc_lite_server=debug".into()),
        )
        .pretty()
        .init();

    let config = Config::from_env();

    tracing::info!(
        port = config.port,
        cache_dir = %config.cache_dir,
        max_file_size_mb = config.max_file_size_mb,
        worker_threads = config.worker_threads,
        "Starting IFC-Lite Server"
    );

    if config.api_token.is_some() {
        tracing::info!(
            "Bearer-token auth ENABLED on compute/parse routes (IFC_SERVER_API_TOKEN set); /api/v1/health stays open"
        );
    } else {
        tracing::warn!(
            "Server is UNAUTHENTICATED: parse/cache routes are open to anyone. Set IFC_SERVER_API_TOKEN to require an Authorization: Bearer <token> header, and/or front the deployment with an edge rate limiter."
        );
    }

    // Initialize the rayon global pool with processing's large worker stacks
    // (EDGE-FFI-1, #7673). Every geometry route runs per-element CSG in
    // `par_iter` jobs on these workers; a default-stack worker that overflows
    // aborts the whole server, which no `CatchPanicLayer` can catch.
    ifc_lite_processing::geometry_pool_builder()
        .num_threads(config.worker_threads)
        .build_global()
        .expect("Failed to initialize rayon thread pool");

    // Initialize cache
    let cache = Arc::new(DiskCache::new(&config.cache_dir).await.with_max_age_days(config.cache_max_age_days));
    // CACHE_MAX_AGE_DAYS: a startup sweep, then hourly (0 = keep forever).
    services::cache_expiry::spawn_expiry_sweeper(Arc::clone(&cache));

    let admission = Arc::new(admission::Admission::new(admission::AdmissionCfg {
        max_concurrent_parses: config.max_concurrent_parses,
        mem_budget_bytes: config.mem_budget_mb as u64 * 1024 * 1024,
        queue_depth: config.admission_queue_depth,
        queue_timeout: Duration::from_secs(config.admission_queue_timeout_secs),
        shed_pct: config.mem_shed_pct,
    }));
    admission::spawn_rss_sampler(Arc::clone(&admission));
    if config.mem_budget_mb == 0 {
        // Budget 0 = memory gate off. Two distinct causes, logged differently
        // by `memory_admission_log_level` below (see its doc for the third,
        // unreachable-here-but-testable case).
        let budget_env = std::env::var("IFC_MEM_BUDGET_MB")
            .ok()
            .and_then(|v| v.parse::<u64>().ok());
        match memory_admission_log_level(budget_env) {
            LogDecision::Info => {
                tracing::info!(
                    max_concurrent_parses = config.max_concurrent_parses,
                    "Memory admission disabled via IFC_MEM_BUDGET_MB=0 (opt-out); only the CPU concurrency gate applies."
                );
            }
            LogDecision::Warn | LogDecision::Active => {
                tracing::warn!(
                    max_concurrent_parses = config.max_concurrent_parses,
                    "Memory admission is OFF (no readable memory ceiling: non-Linux host or /proc unavailable): concurrent large uploads can OOM this replica. Set IFC_MEM_BUDGET_MB, or run under a cgroup memory limit."
                );
            }
        }
    } else {
        tracing::info!(
            max_concurrent_parses = config.max_concurrent_parses,
            mem_budget_mb = config.mem_budget_mb,
            queue_depth = config.admission_queue_depth,
            queue_timeout_secs = config.admission_queue_timeout_secs,
            shed_pct = config.mem_shed_pct,
            "Admission control active (byte budget + RSS breaker)"
        );
    }

    let state = AppState {
        cache,
        config: Arc::new(config.clone()),
        admission,
        data_model_in_flight: Arc::new(in_flight::InFlightKeys::default()),
    };

    // Build router
    let app = build_router(state);

    let addr = SocketAddr::from(([0, 0, 0, 0], config.port));
    tracing::info!("Listening on http://{}", addr);

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .with_context(|| format!("failed to bind to {addr}"))?;
    let listener = write_timeout::WriteTimeoutListener::new(
        listener,
        Duration::from_secs(config.stream_idle_timeout_secs),
    );
    let app = app.into_make_service_with_connect_info::<write_timeout::LiveConnection>();
    axum::serve(listener, app)
        .await
        .context("server exited with an error")?;
    Ok(())
}

#[cfg(test)]
mod auth_and_cache_tests;

#[cfg(test)]
mod memory_admission_log_level_tests;
