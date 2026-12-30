//! Local hybrid HTTP server (`snowline serve`, `REQ-PIPE-09`).
//! Serves the static viewer bundle (`apps/viewer/dist`), canonical REST endpoints,
//! and on-demand `< 2 s` `Domain3DPack v1` generation with per-slug locking & disk caching.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::Result;
use axum::Router;
use axum::extract::{Path as AxumPath, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use snowline_export::builder::build_domain_3d_pack;
use snowline_ingest::terrarium::TerrariumDemClient;
use snowline_normalize::db::SnowlineDb;
use tokio::sync::Mutex;
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};

pub struct ServeState {
    pub db_path: PathBuf,
    pub viewer_exports_dir: PathBuf,
    pub dem_cache_dir: PathBuf,
    pub auto_export_3d: bool,
    pub slug_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl ServeState {
    async fn lock_for_slug(&self, slug: &str) -> Arc<Mutex<()>> {
        let mut map = self.slug_locks.lock().await;
        map.entry(slug.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }
}

async fn api_health(State(st): State<Arc<ServeState>>) -> Response {
    let counts = SnowlineDb::open_read_only(&st.db_path)
        .and_then(|db| db.count_domains())
        .unwrap_or((0, 0));
    let body = serde_json::json!({
        "status": "ok",
        "mode": "local_server",
        "on_demand_3d": st.auto_export_3d,
        "schema_version": snowline_core::CANONICAL_SCHEMA_VERSION,
        "domains_total": counts.0,
        "domains_comparable": counts.1
    });
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json")],
        body.to_string(),
    )
        .into_response()
}

async fn api_catalog(State(st): State<Arc<ServeState>>) -> Response {
    let catalog_path = st.viewer_exports_dir.join("catalog.json");
    if catalog_path.is_file()
        && let Ok(bytes) = std::fs::read(&catalog_path)
    {
        return (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/json")],
            bytes,
        )
            .into_response();
    }
    let Ok(db) = SnowlineDb::open_read_only(&st.db_path) else {
        return (StatusCode::SERVICE_UNAVAILABLE, "database unavailable").into_response();
    };
    let Ok(mut entries) = db.list_catalog_entries() else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "failed to load catalog").into_response();
    };
    let packs_dir = st.viewer_exports_dir.join("packs");
    for e in &mut entries {
        e.has_3d_pack = packs_dir.join(&e.slug).join("manifest.json").is_file();
    }
    match serde_json::to_vec(&entries) {
        Ok(bytes) => (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/json")],
            bytes,
        )
            .into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    }
}

async fn api_sources(State(st): State<Arc<ServeState>>) -> Response {
    let Ok(db) = SnowlineDb::open_read_only(&st.db_path) else {
        return (StatusCode::SERVICE_UNAVAILABLE, "database unavailable").into_response();
    };
    match db.list_sources_status() {
        Ok(rows) => (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/json")],
            serde_json::to_string(&rows).unwrap_or_else(|_| "[]".to_string()),
        )
            .into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    }
}

async fn api_domain_profile(
    State(st): State<Arc<ServeState>>,
    AxumPath(slug): AxumPath<String>,
) -> Response {
    let Ok(db) = SnowlineDb::open_read_only(&st.db_path) else {
        return (StatusCode::SERVICE_UNAVAILABLE, "database unavailable").into_response();
    };
    match db.get_domain_profile(&slug) {
        Ok(Some(profile)) => (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/json")],
            serde_json::to_string(&profile).unwrap_or_default(),
        )
            .into_response(),
        Ok(None) => (StatusCode::NOT_FOUND, "domain not found").into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    }
}

async fn api_pack_file(
    State(st): State<Arc<ServeState>>,
    AxumPath((slug, filename)): AxumPath<(String, String)>,
) -> Response {
    // Allow only the 4 canonical Domain3DPack files (prevents path traversal).
    let content_type = match filename.as_str() {
        "manifest.json" | "vectors.json" | "buildings.json" => "application/json",
        "heightmap.bin" => "application/octet-stream",
        _ => return (StatusCode::BAD_REQUEST, "invalid pack file").into_response(),
    };
    if slug.contains('/') || slug.contains('\\') || slug.contains("..") {
        return (StatusCode::BAD_REQUEST, "invalid slug").into_response();
    }

    let packs_root = st.viewer_exports_dir.join("packs");
    let target = packs_root.join(&slug).join(&filename);

    if !target.is_file() {
        // Optional pre-baked buildings.json never triggers an on-demand DEM pack rebuild.
        if filename == "buildings.json" {
            return (
                StatusCode::NOT_FOUND,
                [(header::CONTENT_TYPE, "application/json")],
                r#"{"error":"buildings_not_found"}"#,
            )
                .into_response();
        }
        if !st.auto_export_3d {
            return (StatusCode::NOT_FOUND, "pack not pre-exported").into_response();
        }
        // Per-slug serialization so concurrent manifest/heightmap/vectors requests generate once.
        let lock = st.lock_for_slug(&slug).await;
        let _guard = lock.lock().await;
        if !target.is_file() {
            let db = match SnowlineDb::open_read_only(&st.db_path) {
                Ok(d) => d,
                Err(e) => return (StatusCode::SERVICE_UNAVAILABLE, e.to_string()).into_response(),
            };
            let profile = match db.get_domain_profile(&slug) {
                Ok(Some(p)) => p,
                Ok(None) => return (StatusCode::NOT_FOUND, "domain not found").into_response(),
                Err(e) => {
                    return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response();
                }
            };
            let (runs, lifts) = match db.get_domain_runs_and_lifts(&profile.domain.id) {
                Ok(rl) => rl,
                Err(e) => {
                    return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response();
                }
            };
            let dem = match TerrariumDemClient::new(&st.dem_cache_dir) {
                Ok(c) => c,
                Err(e) => {
                    return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response();
                }
            };
            tracing::info!(slug = %profile.domain.slug, "generating Domain3DPack on demand");
            if let Err(e) = build_domain_3d_pack(
                &profile.domain,
                &profile.metrics,
                &runs,
                &lifts,
                &dem,
                &packs_root,
            )
            .await
            {
                tracing::error!(error = %e, slug = %slug, "on-demand 3D pack build failed");
                return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response();
            }
        }
    }

    let cache_ctrl = if filename == "manifest.json" {
        "no-cache"
    } else {
        "public, max-age=3600"
    };

    match std::fs::read(&target) {
        Ok(bytes) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, content_type),
                (header::CACHE_CONTROL, cache_ctrl),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => (StatusCode::NOT_FOUND, "pack file missing").into_response(),
    }
}

pub async fn run_server(
    bind: &str,
    db_path: PathBuf,
    viewer_exports_dir: PathBuf,
    dem_cache_dir: PathBuf,
    viewer_dist_dir: PathBuf,
    auto_export_3d: bool,
) -> Result<()> {
    let state = Arc::new(ServeState {
        db_path,
        viewer_exports_dir: viewer_exports_dir.clone(),
        dem_cache_dir,
        auto_export_3d,
        slug_locks: Mutex::new(HashMap::new()),
    });

    let mut app = Router::new()
        .route("/api/health", get(api_health))
        .route("/api/catalog", get(api_catalog))
        .route("/api/sources", get(api_sources))
        .route("/api/domains/{slug}", get(api_domain_profile))
        .route("/api/packs/{slug}/{file}", get(api_pack_file))
        .route("/packs/{slug}/{file}", get(api_pack_file))
        .route("/catalog.json", get(api_catalog))
        .with_state(state)
        .layer(CorsLayer::permissive());

    if viewer_dist_dir.is_dir() {
        let index_html = viewer_dist_dir.join("index.html");
        let service = ServeDir::new(&viewer_dist_dir).fallback(ServeFile::new(index_html));
        app = app.fallback_service(service);
    }

    let listener = tokio::net::TcpListener::bind(bind).await?;
    println!("Snowline server listening on http://{bind} (on-demand 3D: {auto_export_3d})");
    axum::serve(listener, app).await?;
    Ok(())
}
