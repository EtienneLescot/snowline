//! `snowline-normalize`: multi-source entity resolution, 3-tier hierarchy classification
//! (`SubResort ⊂ LinkedArea ⊂ RegionalPass`, `REQ-PIPE-07`), and parallel normalization.

use snowline_core::{DomainKind, MAX_SINGLE_BLOCK_3D_SPAN_M};

#[derive(Debug, thiserror::Error)]
pub enum NormalizeError {
    #[error("normalization error: {0}")]
    Failed(String),
}

/// Classifies a multi-sector domain into `LinkedArea` vs `RegionalPass` (`REQ-PIPE-07`)
/// based on the fraction of total run length belonging to the largest ski-connected component.
#[must_use]
pub fn classify_aggregate_domain(
    has_children: bool,
    has_parent: bool,
    main_connected_component_share: f64,
) -> DomainKind {
    if has_children {
        if main_connected_component_share >= 0.75 {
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
#[must_use]
pub fn is_single_block_3d_eligible(kind: DomainKind, span_max_m: f64) -> bool {
    kind != DomainKind::RegionalPass && span_max_m <= MAX_SINGLE_BLOCK_3D_SPAN_M
}
