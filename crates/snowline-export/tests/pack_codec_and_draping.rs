//! Tests for `Domain3DPack v1` Uint16 heightmap encoding/decoding and 3D vector draping (`REQ-3D-02`).

use snowline_export::{
    RUN_DRAPE_OFFSET_M, decode_heightmap_u16_le, drape_polyline_onto_heightmap,
    encode_heightmap_u16_le, sample_heightmap_bilinear,
};

#[test]
fn req_3d_02_heightmap_u16_roundtrip_sub_5cm_accuracy() {
    let grid_x = 17;
    let grid_z = 17;
    let mut elevs = Vec::with_capacity((grid_x * grid_z) as usize);
    for z in 0..grid_z {
        for x in 0..grid_x {
            // 1000 m to 4000 m ramp (3000 m vertical range)
            let val = 1000.0 + ((x + z) as f64 / 32.0) * 3000.0;
            elevs.push(val);
        }
    }

    let (bytes, min_e, max_e) = encode_heightmap_u16_le(&elevs, grid_x, grid_z).expect("encode");
    assert_eq!(bytes.len(), (grid_x * grid_z * 2) as usize);

    let decoded = decode_heightmap_u16_le(&bytes, grid_x, grid_z, min_e, max_e).expect("decode");
    let max_err = elevs
        .iter()
        .zip(decoded.iter())
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f64, f64::max);

    assert!(
        max_err < 0.05,
        "Uint16 precision over 3000 m range must be < 5 cm, got {max_err} m"
    );
}

#[test]
fn req_3d_02_draping_eliminates_z_fighting_with_exact_3m_offset() {
    // 5×5 inclined plane over 400 m × 400 m: elevation rises linearly along +X from 2000 m to 2400 m.
    let grid_x = 5;
    let grid_z = 5;
    let mut elevs = Vec::new();
    for _z in 0..grid_z {
        for x in 0..grid_x {
            elevs.push(2000.0 + (x as f64) * 100.0);
        }
    }

    // Source polyline has a +18 m DEM mismatch relative to Terrarium heightmap.
    let enu_pts = vec![
        [-100.0, 50.0, 2118.0],
        [0.0, 0.0, 2218.0],
        [100.0, -50.0, 2318.0],
    ];
    let (draped, deltas) = drape_polyline_onto_heightmap(
        &enu_pts,
        &elevs,
        grid_x,
        grid_z,
        400.0,
        400.0,
        RUN_DRAPE_OFFSET_M,
    );

    for (i, &[x_e, y_n, _]) in enu_pts.iter().enumerate() {
        let terrain_y = sample_heightmap_bilinear(&elevs, grid_x, grid_z, 400.0, 400.0, x_e, -y_n);
        let draped_y = draped[i * 3 + 1] as f64;
        assert!(
            (draped_y - (terrain_y + RUN_DRAPE_OFFSET_M)).abs() < 1e-4,
            "draped vertex must sit at exact terrain_y + 3.0 m"
        );
        assert!((deltas[i] - 18.0).abs() < 1e-4);
    }
}
