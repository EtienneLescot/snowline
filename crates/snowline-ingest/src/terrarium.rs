//! AWS Open Data Mapzen Terrarium DEM tile client (`REQ-PIPE-04`).
//! Fetches & caches 256×256 RGB PNG elevation tiles (`z=0..15`) and samples metric ENU heightmaps.

use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;
use std::fs;
use std::path::PathBuf;

use snowline_core::{EnuPoint, EnuProjector};

use crate::{IngestError, build_http_client};

const TERRARIUM_URL_EU: &str = "https://s3.amazonaws.com/elevation-tiles-prod-eu/terrarium";
const TERRARIUM_URL_US: &str = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";
pub const TERRARIUM_ATTRIBUTION: &str = "AWS Open Data Terrain Tiles (Mapzen / Joerd / Copernicus)";
const TILE_SIZE: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TileCoord {
    pub z: u8,
    pub x: u32,
    pub y: u32,
}

/// Decodes an RGB Terrarium pixel into elevation in meters (`REQ-PIPE-04`).
#[inline]
#[must_use]
pub fn decode_terrarium_rgb(r: u8, g: u8, b: u8) -> f64 {
    (f64::from(r) * 256.0 + f64::from(g) + f64::from(b) / 256.0) - 32_768.0
}

/// Converts WGS84 `(lon, lat)` at zoom `z` to continuous Web Mercator tile coordinates `(tx, ty)`.
#[must_use]
pub fn lon_lat_to_tile_f64(lon_deg: f64, lat_deg: f64, z: u8) -> (f64, f64) {
    let n = (1u64 << z) as f64;
    let tx = ((lon_deg + 180.0) / 360.0) * n;
    let lat_rad = lat_deg.clamp(-85.051_128_78, 85.051_128_78).to_radians();
    let ty = (1.0 - (lat_rad.tan() + 1.0 / lat_rad.cos()).ln() / PI) * 0.5 * n;
    (tx, ty)
}

/// Adaptive Terrarium zoom selector matching `REQ-PIPE-04`.
#[must_use]
pub fn select_terrarium_zoom(max_span_m: f64) -> u8 {
    if max_span_m < 6_000.0 {
        13
    } else if max_span_m <= 20_000.0 {
        12
    } else {
        11
    }
}

pub struct TerrariumDemClient {
    client: reqwest::Client,
    cache_dir: PathBuf,
}

impl TerrariumDemClient {
    pub fn new(cache_dir: impl Into<PathBuf>) -> Result<Self, IngestError> {
        let dir = cache_dir.into();
        fs::create_dir_all(&dir)?;
        Ok(Self {
            client: build_http_client()?,
            cache_dir: dir,
        })
    }

    fn tile_path(&self, t: TileCoord) -> PathBuf {
        self.cache_dir
            .join(t.z.to_string())
            .join(t.x.to_string())
            .join(format!("{}.png", t.y))
    }

    /// Loads one 256×256 tile of elevations (meters) from local cache or AWS S3.
    pub async fn fetch_tile_elevations(&self, t: TileCoord) -> Result<Vec<f64>, IngestError> {
        let path = self.tile_path(t);
        let bytes = if path.is_file() {
            fs::read(&path)?
        } else {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            let url_eu = format!("{TERRARIUM_URL_EU}/{}/{}/{}.png", t.z, t.x, t.y);
            let resp = match self.client.get(&url_eu).send().await {
                Ok(r) if r.status().is_success() => r,
                _ => {
                    let url_us = format!("{TERRARIUM_URL_US}/{}/{}/{}.png", t.z, t.x, t.y);
                    self.client.get(&url_us).send().await?.error_for_status()?
                }
            };
            let data = resp.bytes().await?.to_vec();
            let part = path.with_extension("png.part");
            fs::write(&part, &data)?;
            fs::rename(&part, &path)?;
            data
        };

        let img = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)?.to_rgb8();
        let mut elevs = Vec::with_capacity(TILE_SIZE * TILE_SIZE);
        for py in 0..TILE_SIZE {
            for px in 0..TILE_SIZE {
                let p = img.get_pixel(px as u32, py as u32).0;
                elevs.push(decode_terrarium_rgb(p[0], p[1], p[2]));
            }
        }
        Ok(elevs)
    }

    /// Samples an ENU-centered `grid_x × grid_z` heightmap (row 0 = North `-depth/2` in Three.js Z,
    /// row `grid_z - 1` = South `+depth/2`; col 0 = West `-width/2`, col `grid_x - 1` = East `+width/2`).
    pub async fn sample_enu_heightmap(
        &self,
        projector: &EnuProjector,
        width_x_m: f64,
        depth_z_m: f64,
        grid_x: u32,
        grid_z: u32,
    ) -> Result<(Vec<f64>, u8), IngestError> {
        let zoom = select_terrarium_zoom(width_x_m.max(depth_z_m));
        let max_tile = (1u32 << zoom) - 1;

        // Collect all required tiles covering the four corners + grid.
        let mut needed: HashSet<TileCoord> = HashSet::new();
        let corners = [
            (-0.5 * width_x_m, 0.5 * depth_z_m),
            (0.5 * width_x_m, 0.5 * depth_z_m),
            (-0.5 * width_x_m, -0.5 * depth_z_m),
            (0.5 * width_x_m, -0.5 * depth_z_m),
        ];
        let mut min_tx = u32::MAX;
        let mut max_tx = 0u32;
        let mut min_ty = u32::MAX;
        let mut max_ty = 0u32;
        for (ex, ny) in corners {
            let g = projector.from_enu(EnuPoint::new(ex, ny, 0.0));
            let (tx, ty) = lon_lat_to_tile_f64(g.lon, g.lat, zoom);
            let ix = (tx.floor() as i64).clamp(0, max_tile as i64) as u32;
            let iy = (ty.floor() as i64).clamp(0, max_tile as i64) as u32;
            min_tx = min_tx.min(ix);
            max_tx = max_tx.max(ix);
            min_ty = min_ty.min(iy);
            max_ty = max_ty.max(iy);
        }
        // Include 1-tile padding on max edges for bilinear edge pixels.
        let max_tx_pad = (max_tx + 1).min(max_tile);
        let max_ty_pad = (max_ty + 1).min(max_tile);
        for ty in min_ty..=max_ty_pad {
            for tx in min_tx..=max_tx_pad {
                needed.insert(TileCoord {
                    z: zoom,
                    x: tx,
                    y: ty,
                });
            }
        }

        // Fetch tiles concurrently in bounded batches.
        let tiles_vec: Vec<TileCoord> = needed.into_iter().collect();
        let mut tile_cache: HashMap<TileCoord, Vec<f64>> = HashMap::with_capacity(tiles_vec.len());
        for chunk in tiles_vec.chunks(8) {
            let futs = chunk.iter().map(|&t| async move {
                let data = self.fetch_tile_elevations(t).await?;
                Ok::<(TileCoord, Vec<f64>), IngestError>((t, data))
            });
            for res in futures_util::future::join_all(futs).await {
                let (t, data) = res?;
                tile_cache.insert(t, data);
            }
        }

        let sample_pixel = |gx_pix: i64, gy_pix: i64| -> f64 {
            let max_global = ((1i64 << zoom) * (TILE_SIZE as i64)) - 1;
            let cx = gx_pix.clamp(0, max_global);
            let cy = gy_pix.clamp(0, max_global);
            let tx = (cx / (TILE_SIZE as i64)) as u32;
            let ty = (cy / (TILE_SIZE as i64)) as u32;
            let lx = (cx % (TILE_SIZE as i64)) as usize;
            let ly = (cy % (TILE_SIZE as i64)) as usize;
            tile_cache
                .get(&TileCoord {
                    z: zoom,
                    x: tx,
                    y: ty,
                })
                .map_or(0.0, |buf| buf[ly * TILE_SIZE + lx])
        };

        let gx = grid_x as usize;
        let gz = grid_z as usize;
        let mut out = Vec::with_capacity(gx * gz);

        for iz in 0..gz {
            // iz=0 -> North (+depth/2 in ENU y_north), iz=gz-1 -> South (-depth/2 in ENU y_north)
            let v_frac = (iz as f64) / ((gz - 1).max(1) as f64);
            let y_north = 0.5 * depth_z_m - v_frac * depth_z_m;
            for ix in 0..gx {
                let u_frac = (ix as f64) / ((gx - 1).max(1) as f64);
                let x_east = -0.5 * width_x_m + u_frac * width_x_m;
                let g = projector.from_enu(EnuPoint::new(x_east, y_north, 0.0));
                let (tx, ty) = lon_lat_to_tile_f64(g.lon, g.lat, zoom);
                let px = tx * (TILE_SIZE as f64) - 0.5;
                let py = ty * (TILE_SIZE as f64) - 0.5;
                let x0 = px.floor() as i64;
                let y0 = py.floor() as i64;
                let fx = px - (x0 as f64);
                let fy = py - (y0 as f64);

                let e00 = sample_pixel(x0, y0);
                let e10 = sample_pixel(x0 + 1, y0);
                let e01 = sample_pixel(x0, y0 + 1);
                let e11 = sample_pixel(x0 + 1, y0 + 1);
                let e0 = e00 + (e10 - e00) * fx;
                let e1 = e01 + (e11 - e01) * fx;
                out.push(e0 + (e1 - e0) * fy);
            }
        }

        Ok((out, zoom))
    }
}
