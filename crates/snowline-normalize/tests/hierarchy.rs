//! Tests for 3-tier domain hierarchy (`SubResort ⊂ LinkedArea ⊂ RegionalPass`, `REQ-PIPE-07`).

use snowline_core::DomainKind;
use snowline_normalize::{classify_aggregate_domain, is_single_block_3d_eligible};

#[test]
fn req_pipe_07_hierarchy_linked_vs_regional_pass_and_35km_cap() {
    assert_eq!(
        classify_aggregate_domain(true, false, 0.92),
        DomainKind::LinkedArea
    );
    assert_eq!(
        classify_aggregate_domain(true, false, 0.42),
        DomainKind::RegionalPass
    );
    assert_eq!(
        classify_aggregate_domain(false, true, 1.0),
        DomainKind::SubResort
    );
    assert_eq!(
        classify_aggregate_domain(false, false, 1.0),
        DomainKind::Standalone
    );

    // LinkedArea <= 35 km (e.g. Les 3 Vallées ~25 km) is single-block eligible
    assert!(is_single_block_3d_eligible(
        DomainKind::LinkedArea,
        25_000.0
    ));
    // Oversized > 35 km or RegionalPass triggers RegionalPassSectorPicker
    assert!(!is_single_block_3d_eligible(
        DomainKind::LinkedArea,
        42_000.0
    ));
    assert!(!is_single_block_3d_eligible(
        DomainKind::RegionalPass,
        18_000.0
    ));
}
