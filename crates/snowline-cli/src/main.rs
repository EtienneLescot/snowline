//! Unified `snowline` CLI (`REQ-PIPE-08`, `REQ-PIPE-09`).

use std::fs;
use std::path::PathBuf;

use anyhow::Result;
use clap::{Parser, Subcommand};
use schemars::schema_for;
use snowline_core::{CatalogEntry, DomainProfile};
use snowline_export::{Domain3DPackManifest, Domain3DVectors};

#[derive(Debug, Parser)]
#[command(
    name = "snowline",
    version,
    about = "Snowline: global ski domain geospatial standards, 3D exporter, local server, and MCP"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Export versioned JSON Schemas for SDD contracts into `schemas/`.
    ExportSchemas {
        #[arg(long, default_value = "schemas")]
        out: PathBuf,
    },
    /// Ingest raw data from a configured Tier 1-3 source connector (Milestone M1/M2).
    Ingest {
        #[arg(long)]
        source: String,
    },
    /// Normalize raw sources into the canonical SQLite warehouse (Milestone M1).
    Normalize {
        #[arg(long)]
        all: bool,
    },
    /// Export the global `catalog.json` for viewers (Milestone M1).
    ExportCatalog {
        #[arg(long, default_value = "data/exports/viewer/catalog.json")]
        out: PathBuf,
    },
    /// Export `Domain3DPack v1` bundles for selected domain slugs (Milestone M2).
    Export3d {
        #[arg(long)]
        domains: String,
        #[arg(long, default_value = "data/exports/viewer/packs")]
        out: PathBuf,
    },
    /// Launch local hybrid HTTP server with on-demand 3D pack generation (Milestone M2).
    Serve {
        #[arg(long, default_value = "127.0.0.1:4173")]
        bind: String,
    },
    /// Launch the AI-First MCP server (`stdio` or `http`, Milestone M3).
    Mcp {
        #[arg(long, default_value = "stdio")]
        transport: String,
    },
}

fn export_schemas(out_dir: &PathBuf) -> Result<()> {
    fs::create_dir_all(out_dir)?;

    let files = [
        (
            "canonical-v1.schema.json",
            serde_json::to_string_pretty(&schema_for!(DomainProfile))?,
        ),
        (
            "catalog-v1.schema.json",
            serde_json::to_string_pretty(&schema_for!(Vec<CatalogEntry>))?,
        ),
        (
            "domain3dpack-v1.schema.json",
            serde_json::to_string_pretty(&schema_for!(Domain3DPackManifest))?,
        ),
        (
            "domain3dvectors-v1.schema.json",
            serde_json::to_string_pretty(&schema_for!(Domain3DVectors))?,
        ),
    ];

    for (name, content) in files {
        let path = out_dir.join(name);
        fs::write(&path, format!("{content}\n"))?;
        println!("wrote {}", path.display());
    }
    Ok(())
}

fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();

    let cli = Cli::parse();
    tracing::debug!(
        schema = snowline_core::CANONICAL_SCHEMA_VERSION,
        mcp = snowline_mcp::MCP_CONTRACT_VERSION,
        "snowline CLI invoked"
    );
    match cli.command {
        Commands::ExportSchemas { out } => export_schemas(&out)?,
        other => {
            anyhow::bail!(
                "Command {:?} is scheduled for upcoming Milestones M1-M3 (see specs/05-roadmap-and-acceptance.md)",
                other
            );
        }
    }
    Ok(())
}
