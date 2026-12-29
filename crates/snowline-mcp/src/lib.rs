//! `snowline-mcp`: AI-First official Rust MCP server (`rmcp`, `specs/03-mcp-ai-interface.md`).
//! Full tool/resource/prompt handlers will be wired in Milestone M3 once the M1/M2 SQLite
//! canonical warehouse and 3D exporter are populated.

pub const MCP_CONTRACT_VERSION: &str = "mcp-v1";
pub const CANONICAL_TARGET_VERSION: &str = snowline_core::CANONICAL_SCHEMA_VERSION;

#[derive(Debug, thiserror::Error)]
pub enum McpError {
    #[error("MCP server error: {0}")]
    Server(String),
}
