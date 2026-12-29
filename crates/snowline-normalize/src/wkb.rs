//! Pure-Rust GeoPackage binary (`GP`) + ISO/EWKB 2D/3D geometry decoder.

use snowline_core::GeoPoint;

#[derive(Debug, Clone, PartialEq)]
pub enum DecodedGeometry {
    Point(GeoPoint),
    LineString(Vec<GeoPoint>),
    MultiLineString(Vec<Vec<GeoPoint>>),
    Polygon(Vec<Vec<GeoPoint>>),
    MultiPolygon(Vec<Vec<Vec<GeoPoint>>>),
}

struct Cursor<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Cursor<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
    }

    fn read_u8(&mut self) -> Option<u8> {
        let b = *self.bytes.get(self.pos)?;
        self.pos += 1;
        Some(b)
    }

    fn read_u32(&mut self, le: bool) -> Option<u32> {
        let slice = self.bytes.get(self.pos..self.pos + 4)?;
        self.pos += 4;
        let arr: [u8; 4] = slice.try_into().ok()?;
        Some(if le {
            u32::from_le_bytes(arr)
        } else {
            u32::from_be_bytes(arr)
        })
    }

    fn read_f64(&mut self, le: bool) -> Option<f64> {
        let slice = self.bytes.get(self.pos..self.pos + 8)?;
        self.pos += 8;
        let arr: [u8; 8] = slice.try_into().ok()?;
        Some(if le {
            f64::from_le_bytes(arr)
        } else {
            f64::from_be_bytes(arr)
        })
    }

    fn read_point(&mut self, le: bool, has_z: bool, has_m: bool) -> Option<GeoPoint> {
        let lon = self.read_f64(le)?;
        let lat = self.read_f64(le)?;
        let elev_m = if has_z { self.read_f64(le)? } else { 0.0 };
        if has_m {
            let _ = self.read_f64(le)?;
        }
        Some(GeoPoint::new(lon, lat, elev_m))
    }

    fn read_ring(&mut self, le: bool, has_z: bool, has_m: bool) -> Option<Vec<GeoPoint>> {
        let count = self.read_u32(le)? as usize;
        if count > 1_000_000 {
            return None;
        }
        let mut pts = Vec::with_capacity(count);
        for _ in 0..count {
            pts.push(self.read_point(le, has_z, has_m)?);
        }
        Some(pts)
    }

    fn read_wkb(&mut self) -> Option<DecodedGeometry> {
        let byte_order = self.read_u8()?;
        let le = byte_order == 1;
        let raw_type = self.read_u32(le)?;

        // Support both EWKB high-bit flags (0x8000_0000 = Z, 0x4000_0000 = M, 0x2000_0000 = SRID)
        // and ISO SQL/MM type codes (1000..1999 = Z, 2000..2999 = M, 3000..3999 = ZM).
        let ewkb_z = (raw_type & 0x8000_0000) != 0;
        let ewkb_m = (raw_type & 0x4000_0000) != 0;
        let ewkb_srid = (raw_type & 0x2000_0000) != 0;
        if ewkb_srid {
            let _ = self.read_u32(le)?;
        }
        let masked = raw_type & 0x0FFF_FFFF;
        let iso_dim = masked / 1000;
        let base_type = masked % 1000;
        let has_z = ewkb_z || iso_dim == 1 || iso_dim == 3;
        let has_m = ewkb_m || iso_dim == 2 || iso_dim == 3;

        match base_type {
            1 => Some(DecodedGeometry::Point(self.read_point(le, has_z, has_m)?)),
            2 => Some(DecodedGeometry::LineString(
                self.read_ring(le, has_z, has_m)?,
            )),
            3 => {
                let n_rings = self.read_u32(le)? as usize;
                let mut rings = Vec::with_capacity(n_rings);
                for _ in 0..n_rings {
                    rings.push(self.read_ring(le, has_z, has_m)?);
                }
                Some(DecodedGeometry::Polygon(rings))
            }
            5 => {
                let n = self.read_u32(le)? as usize;
                let mut lines = Vec::with_capacity(n);
                for _ in 0..n {
                    if let DecodedGeometry::LineString(pts) = self.read_wkb()? {
                        lines.push(pts);
                    }
                }
                Some(DecodedGeometry::MultiLineString(lines))
            }
            6 => {
                let n = self.read_u32(le)? as usize;
                let mut polys = Vec::with_capacity(n);
                for _ in 0..n {
                    if let DecodedGeometry::Polygon(rings) = self.read_wkb()? {
                        polys.push(rings);
                    }
                }
                Some(DecodedGeometry::MultiPolygon(polys))
            }
            _ => None,
        }
    }
}

/// Decodes a GeoPackage geometry BLOB (strips the `GP` header + optional envelope, then parses WKB).
#[must_use]
pub fn decode_gpkg_geometry(blob: &[u8]) -> Option<DecodedGeometry> {
    if blob.len() < 8 || blob[0] != b'G' || blob[1] != b'P' {
        // Fallback: try raw WKB directly
        let mut c = Cursor::new(blob);
        return c.read_wkb();
    }
    let flags = blob[3];
    let is_empty = (flags & 0x10) != 0;
    if is_empty {
        return None;
    }
    let envelope_type = (flags >> 1) & 0x07;
    let envelope_bytes = match envelope_type {
        0 => 0,
        1 => 32,
        2 | 3 => 48,
        4 => 64,
        _ => return None,
    };
    let wkb_offset = 8 + envelope_bytes;
    if wkb_offset >= blob.len() {
        return None;
    }
    let mut c = Cursor::new(&blob[wkb_offset..]);
    c.read_wkb()
}
