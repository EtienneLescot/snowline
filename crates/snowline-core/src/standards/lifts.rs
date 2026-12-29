//! Lift fleet analytics & Vertical Transport Meters per Hour (`VTMH`, `REQ-STD-06`).

use std::collections::BTreeMap;

use crate::geo_enu::EnuPoint;
use crate::model::{LiftSummary, LiftType, SkiLift};
use crate::standards::linear::polyline_lengths;

/// Whether a lift counts as a "fast / high-comfort" lift (detachable chair, gondola, cable car, funicular, train).
#[must_use]
pub fn is_fast_lift(lift: &SkiLift) -> bool {
    if lift.detachable == Some(true) {
        return true;
    }
    matches!(
        lift.lift_type,
        LiftType::CableCar
            | LiftType::Gondola
            | LiftType::MixedLift
            | LiftType::Funicular
            | LiftType::Train
    )
}

/// Populates per-lift 3D length, vertical rise, VTMH and computes the domain `LiftSummary`.
#[must_use]
pub fn compute_lifts_summary(
    lifts: &mut [SkiLift],
    lift_enu: &[Vec<EnuPoint>],
    groomed_surface_3d_ha: f64,
    effective_linear_3d_km: f64,
) -> LiftSummary {
    let mut by_type: BTreeMap<LiftType, u32> = BTreeMap::new();
    let mut fast_count = 0u32;
    let mut total_lift_length_m = 0.0;
    let mut total_vtmh = 0.0;
    let mut vtmh_known_count = 0u32;

    for (lift, enu) in lifts.iter_mut().zip(lift_enu.iter()) {
        if enu.len() >= 2 {
            let (_, l3d) = polyline_lengths(enu);
            lift.length_3d_m = l3d;
            let mut min_z = f64::INFINITY;
            let mut max_z = f64::NEG_INFINITY;
            for p in enu {
                min_z = min_z.min(p.z_m);
                max_z = max_z.max(p.z_m);
            }
            lift.elevation_min_m = min_z;
            lift.elevation_max_m = max_z;
            lift.vertical_rise_m = (max_z - min_z).max(0.0);
        }

        if let Some(cap) = lift.capacity_pph {
            let vtmh = (cap as f64) * lift.vertical_rise_m;
            lift.vtmh = Some(vtmh);
            total_vtmh += vtmh;
            vtmh_known_count += 1;
        } else {
            lift.vtmh = None;
        }

        *by_type.entry(lift.lift_type).or_insert(0) += 1;
        if is_fast_lift(lift) {
            fast_count += 1;
        }
        total_lift_length_m += lift.length_3d_m;
    }

    let total_count = lifts.len() as u32;
    let pct_fast_lifts = if total_count > 0 {
        100.0 * (fast_count as f64) / (total_count as f64)
    } else {
        0.0
    };
    let vtmh_coverage_pct = if total_count > 0 {
        100.0 * (vtmh_known_count as f64) / (total_count as f64)
    } else {
        0.0
    };
    let total_vtmh_opt = if vtmh_known_count > 0 {
        Some(total_vtmh)
    } else {
        None
    };

    let groomed_ha_per_lift = if total_count > 0 {
        Some(groomed_surface_3d_ha / (total_count as f64))
    } else {
        None
    };
    let effective_km_per_lift = if total_count > 0 {
        Some(effective_linear_3d_km / (total_count as f64))
    } else {
        None
    };
    let vtmh_per_groomed_ha = match (total_vtmh_opt, groomed_surface_3d_ha > 1e-6) {
        (Some(v), true) => Some(v / groomed_surface_3d_ha),
        _ => None,
    };

    LiftSummary {
        total_count,
        by_type,
        pct_fast_lifts,
        total_lift_length_m,
        total_vtmh: total_vtmh_opt,
        vtmh_coverage_pct,
        groomed_ha_per_lift,
        effective_km_per_lift,
        vtmh_per_groomed_ha,
    }
}
