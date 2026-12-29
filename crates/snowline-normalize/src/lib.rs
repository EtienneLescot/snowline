//! `snowline-normalize`: GeoPackage WKB decoder, canonical SQLite warehouse,
//! 3-tier hierarchy classification (`SubResort ⊂ LinkedArea ⊂ RegionalPass`), and parallel normalizer.

pub mod db;
pub mod pipeline;
pub mod wkb;

use snowline_core::{DomainKind, MAX_SINGLE_BLOCK_3D_SPAN_M};

#[derive(Debug, thiserror::Error)]
pub enum NormalizeError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("SQLite error: {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("normalization error: {0}")]
    Failed(String),
}

/// Classifies a multi-sector domain into `LinkedArea` vs `RegionalPass` (`REQ-PIPE-07`).
///
/// Compact massifs (`span_max_m <= 40 km` with `>= 40%` main connected component share, or
/// `<= 25 km` despite local village shuttle / OSM connector gaps) classify as `LinkedArea`.
/// Multi-valley passes exceeding `40 km` or disjoint `25–40 km` passes (`< 40%` share) classify
/// as `RegionalPass`.
#[must_use]
pub fn classify_aggregate_domain(
    has_children: bool,
    has_parent: bool,
    main_connected_component_share: f64,
    span_max_m: f64,
) -> DomainKind {
    if has_children {
        if span_max_m <= MAX_SINGLE_BLOCK_3D_SPAN_M
            && (main_connected_component_share >= 0.40 || span_max_m <= 25_000.0)
        {
            DomainKind::LinkedArea
        } else {
            DomainKind::RegionalPass
        }
    } else if has_parent {
        DomainKind::SubResort
    } else {
        DomainKind::Standalone
    }
}

/// Determines whether a domain can be rendered directly as a single 3D diorama block (`REQ-DATA-01`).
/// Purely spatial (`span_max_m <= MAX_SINGLE_BLOCK_3D_SPAN_M`, i.e. `<= 40 km`) so compact massifs
/// are never artificially blocked from single-block 3D rendering.
#[must_use]
pub fn is_single_block_3d_eligible(_kind: DomainKind, span_max_m: f64) -> bool {
    span_max_m <= MAX_SINGLE_BLOCK_3D_SPAN_M
}

/// Produces a clean, deterministic ASCII URL slug (transliterating common European diacritics).
#[must_use]
pub fn slugify_domain_name(name: &str, primary_country: Option<&str>) -> String {
    let mut out = String::with_capacity(name.len() + 4);
    let mut prev_dash = true;
    for ch in name.chars() {
        let mapped: &str = match ch {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'À' | 'Á' | 'Â' | 'Ã' | 'Ä' | 'Å' => {
                "a"
            }
            'ç' | 'Ç' => "c",
            'è' | 'é' | 'ê' | 'ë' | 'È' | 'É' | 'Ê' | 'Ë' => "e",
            'ì' | 'í' | 'î' | 'ï' | 'Ì' | 'Í' | 'Î' | 'Ï' => "i",
            'ñ' | 'Ñ' => "n",
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'Ò' | 'Ó' | 'Ô' | 'Õ' | 'Ö' | 'Ø' => {
                "o"
            }
            'ù' | 'ú' | 'û' | 'ü' | 'Ù' | 'Ú' | 'Û' | 'Ü' => "u",
            'ý' | 'ÿ' | 'Ý' => "y",
            'ß' => "ss",
            'æ' | 'Æ' => "ae",
            'œ' | 'Œ' => "oe",
            c if c.is_ascii_alphanumeric() => {
                out.push(c.to_ascii_lowercase());
                prev_dash = false;
                continue;
            }
            _ => {
                if !prev_dash {
                    out.push('-');
                    prev_dash = true;
                }
                continue;
            }
        };
        out.push_str(mapped);
        prev_dash = false;
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        out.push_str("domain");
    }
    if let Some(cc) = primary_country
        && !cc.is_empty()
    {
        let suffix = cc.to_ascii_lowercase();
        if !out.ends_with(&format!("-{suffix}")) {
            out.push('-');
            out.push_str(&suffix);
        }
    }
    out
}
