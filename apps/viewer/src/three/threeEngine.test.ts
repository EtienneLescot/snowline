import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type {
  AtmosphereMood,
  BuildingFootprint3D,
  LiveWeatherSnapshot,
  Loaded3DPack,
  PinMarker3D,
} from '../types';
import { buildMergedBuildingsGeometry, createBuildingsLayer } from './buildingsMesh';
import { buildDiorama, computeSkiableSummitPoint, WORLD_SCALE } from './dioramaBuilder';
import { resolveQualityProfile } from './perfGovernor';
import { createPinBeaconSystem } from './pinBeacon';
import {
  atmosphereMoodToInt,
  createAlpineTerrainMaterial,
  createSkirtMaterial,
  getMoodScenePalette,
  syncSkirtMaterialMood,
  syncTerrainMaterialMood,
} from './terrainShader';
import { createWeatherParticlesSystem } from './weatherParticles';

function makeSyntheticPack(): Loaded3DPack {
  const gridX = 9;
  const gridZ = 9;
  const widthXM = 1600;
  const depthZM = 1600;
  const elevations = new Float32Array(gridX * gridZ);
  // Sloped alpine terrain rising from South (z = +800 -> 1500m) to North (z = -800 -> 2300m)
  for (let iz = 0; iz < gridZ; iz++) {
    const fracNorth = 1 - iz / (gridZ - 1); // iz=0 is North (-depth/2)
    for (let ix = 0; ix < gridX; ix++) {
      elevations[iz * gridX + ix] = 1500 + fracNorth * 800 + (ix - 4) * 5;
    }
  }
  return {
    manifest: {
      schema_version: 'domain3dpack-v1',
      domain_id: 'test-resort',
      slug: 'test-resort',
      name: 'Test Alpine Resort',
      primary_country_iso2: 'FR',
      countries: ['FR'],
      origin_lat: 45.33,
      origin_lon: 6.58,
      bounds_m: {
        width_x_m: widthXM,
        depth_z_m: depthZM,
        terrain_min_y_m: 1480,
        terrain_max_y_m: 2320,
        skiable_min_y_m: 1550,
        skiable_max_y_m: 2280,
      },
      recommended_bearing_deg: 30,
      heightmap: {
        file: 'heightmap.bin',
        grid_x: gridX,
        grid_z: gridZ,
        encoding: 'uint16_le',
        min_elev_m: 1480,
        max_elev_m: 2320,
        dem_source: 'test',
      },
      dem_reconciliation_median_delta_m: 0,
      metrics: {} as Loaded3DPack['manifest']['metrics'],
      attributions: [],
    },
    elevations,
    vectors: {
      schema_version: 'domain3dpack-v1',
      runs: [
        {
          id: 'r1',
          name: 'Black Wall',
          ref_code: 'B1',
          difficulty_raw: 'advanced',
          difficulty_normalized: 't4_advanced',
          grooming: 'classic',
          snowmaking: true,
          is_catwalk_suspect: false,
          overlap_factor: 1.0,
          length_3d_m: 1200,
          effective_length_3d_m: 1200,
          vertical_drop_m: 500,
          slope_mean_deg: 24,
          slope_p90_deg: 32,
          slope_max_50m_deg: 38,
          aspect_deg: 0,
          points: [0, 2200, -400, 0, 1700, 400],
        },
        {
          id: 'r2',
          name: 'Blue Cruiser',
          ref_code: 'BL2',
          difficulty_raw: 'easy',
          difficulty_normalized: 't2_easy',
          grooming: 'classic',
          snowmaking: false,
          is_catwalk_suspect: false,
          overlap_factor: 1.0,
          length_3d_m: 900,
          effective_length_3d_m: 900,
          vertical_drop_m: 250,
          slope_mean_deg: 14,
          slope_p90_deg: 18,
          slope_max_50m_deg: 22,
          aspect_deg: 10,
          points: [100, 1950, -100, 100, 1700, 300],
        },
      ],
      lifts: [
        {
          id: 'l1',
          name: 'Gondola Express',
          lift_type: 'gondola',
          detachable: true,
          capacity_pph: 2800,
          vertical_rise_m: 550,
          length_3d_m: 1100,
          points: [-50, 1650, 400, -50, 2200, -400],
        },
      ],
      longest_vertical_chain: {
        drop_m: 500,
        start_elev_m: 2200,
        end_elev_m: 1700,
        run_ids: ['r1'],
        points: [0, 2200, -400, 0, 1700, 400],
      },
    },
  };
}

function makeWeather(overrides: Partial<LiveWeatherSnapshot> = {}): LiveWeatherSnapshot {
  const base = {
    slug: 'test-resort',
    mode: 'live' as const,
    dateIso: null,
    observedAtIso: '2026-01-15T12:00',
    fetchedAtMs: Date.now(),
    lat: 45.33,
    lon: 6.58,
    gridElevM: 1800,
    p50ElevM: 1900,
    tempGridC: -1.5,
    tempP50C: -2.15,
    freezingLevelM: 2100,
    freezingLevelSource: 'model' as const,
    rainSnowLineM: 1850,
    wmoCode: 73,
    condition: 'snow' as const,
    precipMmH: 2.0,
    rainMmH: 0.0,
    snowfallCmH: 1.8,
    precipIntensity: 0.65,
    cloudCoverPct: 85,
    windSpeedKmh: 22,
    snowDepthCm: 110,
    freshSnow24hCm: 12,
    freshSnow72hCm: 28,
    isDay: true,
    dailySnowfallSumCm: 18,
    dailyRainSumMm: 0,
    fromCache: false,
    ...overrides,
  };
  return base as LiveWeatherSnapshot;
}

describe('terrainShader & atmosphere moods (REQ-MOOD-01..03, REQ-LIVE-06)', () => {
  const allMoods: AtmosphereMood[] = [
    'carto_alpine',
    'bluebird_snow',
    'alpenglow',
    'storm_powder',
    'night_ski',
  ];

  it('returns distinct cohesive palettes for all 5 moods across dark & light themes', () => {
    for (const mood of allMoods) {
      for (const light of [false, true]) {
        const pal = getMoodScenePalette(mood, light);
        expect(pal.sunPos).toHaveLength(3);
        expect(pal.sunIntensity).toBeGreaterThan(0);
        expect(pal.ambientIntensity).toBeGreaterThan(0);
        expect(pal.fogDensity).toBeGreaterThanOrEqual(0);
      }
    }
    expect(getMoodScenePalette('carto_alpine', false).fogDensity).toBe(0);
    expect(getMoodScenePalette('storm_powder', false).fogDensity).toBeGreaterThan(0.001);
    expect(getMoodScenePalette('night_ski', false).backgroundHex).toBe(0x050a18);
  });

  it('creates terrain material with exag/mood/fog/snowpack uniforms and fwidth cyan LPN isoline', () => {
    const mat = createAlpineTerrainMaterial({
      minElevM: 1480,
      maxElevM: 2320,
      terrainMode: 0,
      mood: 'bluebird_snow',
      lightTheme: false,
      exag: 1.6,
      snowlineEnabled: true,
      snowlineM: 1850,
    });
    expect(mat.uniforms.uMood.value).toBe(atmosphereMoodToInt('bluebird_snow'));
    expect(mat.uniforms.uExag.value).toBe(1.6);
    expect(mat.uniforms.uFogDensity.value).toBeGreaterThan(0);

    // Default snowpack uniforms (`REQ-LIVE-06`): inactive -> stylized winter mood
    expect(mat.uniforms.uSnowpackActive.value).toBe(0.0);
    expect(mat.uniforms.uSnowpackCover.value).toBe(1.0);
    expect(mat.uniforms.uSnowpackBaseM.value).toBe(0.0);

    // Verify GLSL defines decoupled snowpack uniforms, crisp fwidth cyan isoline & opt-in refined hover hairline
    expect(mat.fragmentShader).toContain('uniform float uSnowpackActive');
    expect(mat.fragmentShader).toContain('uniform float uSnowpackCover');
    expect(mat.fragmentShader).toContain('uniform float uSnowpackBaseM');
    expect(mat.fragmentShader).toContain('uniform float uHoverElevM');
    expect(mat.fragmentShader).toContain('fwidth(vElevM)');
    expect(mat.uniforms.uHoverElevM.value).toBe(-1.0);

    syncTerrainMaterialMood(mat, 'alpenglow', false);
    expect(mat.uniforms.uMood.value).toBe(atmosphereMoodToInt('alpenglow'));
    expect((mat.uniforms.uFogColor.value as THREE.Color).getHex()).toBe(
      getMoodScenePalette('alpenglow', false).fogHex,
    );
    // Syncing mood must not clobber snowpack uniforms
    expect(mat.uniforms.uSnowpackActive.value).toBe(0.0);
    mat.dispose();
  });

  it('creates engraved 500m/1000m strata skirt ShaderMaterial with opt-in hover hairline and syncs mood & fog (REQ-3D-11..12)', () => {
    const skirtMat = createSkirtMaterial({
      baseColorHex: 0x161f2c,
      mood: 'carto_alpine',
      lightTheme: false,
      strataBaseM: 0,
    });
    expect(skirtMat).toBeInstanceOf(THREE.ShaderMaterial);
    expect(skirtMat.uniforms.uStrataBaseM.value).toBe(0);
    expect(skirtMat.uniforms.uHoverElevM.value).toBe(-1.0);
    expect(skirtMat.vertexShader).toContain('attribute float aElevM');
    expect(skirtMat.fragmentShader).toContain('500.0');
    expect(skirtMat.fragmentShader).toContain('1000.0');
    expect(skirtMat.fragmentShader).toContain('uHoverElevM');

    syncSkirtMaterialMood(skirtMat, 0x0a1224, 'night_ski', false);
    expect((skirtMat.uniforms.uBaseColor.value as THREE.Color).getHex()).toBe(0x0a1224);
    expect(skirtMat.uniforms.uMood.value).toBe(atmosphereMoodToInt('night_ski'));
    expect(skirtMat.uniforms.uFogDensity.value).toBeGreaterThan(0);
    skirtMat.dispose();
  });
});

describe('buildingsMesh (REQ-BLD-02..03)', () => {
  it('merges pitched & flat footprints into ONE single-draw-call BufferGeometry with -2 m foundation skirt', () => {
    const pack = makeSyntheticPack();
    const footprints: BuildingFootprint3D[] = [
      {
        id: 'way/1',
        // Rectangular chalet on sloped ground around (0, 0) where terrain elev = 1900 m
        polygon: [
          [-10, -6],
          [10, -6],
          [10, 6],
          [-10, 6],
        ],
        centroidXM: 0,
        centroidZM: 0,
        heightM: 8.5,
        roofStyle: 'pitched',
        buildingType: 'chalet',
        areaSqM: 240,
        hash: 0.25,
      },
      {
        id: 'way/2',
        // Large flat-roofed hotel
        polygon: [
          [40, 20],
          [75, 20],
          [75, 45],
          [55, 45],
          [55, 35],
          [40, 35],
        ],
        centroidXM: 57,
        centroidZM: 30,
        heightM: 14.0,
        roofStyle: 'flat',
        buildingType: 'hotel',
        areaSqM: 700,
        hash: 0.72,
      },
    ];

    const { geometry, count } = buildMergedBuildingsGeometry(footprints, pack);
    expect(count).toBe(2);

    const pos = geometry.attributes.position as THREE.BufferAttribute;
    const norm = geometry.attributes.normal as THREE.BufferAttribute;
    const anchors = geometry.attributes.aElevAnchor as THREE.BufferAttribute;
    const data = geometry.attributes.aBuildingData as THREE.BufferAttribute;
    expect(pos.count).toBeGreaterThan(30);

    // Every roof vertex must have upward-facing normal (+Y > 0)
    let roofVerts = 0;
    let wallBaseVerts = 0;
    let minAnchorElev = Infinity;
    for (let i = 0; i < pos.count; i++) {
      const isRoof = data.getX(i);
      const anchorM = anchors.getX(i);
      const archOffsetM = anchors.getY(i);
      if (isRoof > 0.5) {
        roofVerts++;
        expect(norm.getY(i)).toBeGreaterThan(0);
      } else if (archOffsetM === 0) {
        wallBaseVerts++;
        if (anchorM < minAnchorElev) minAnchorElev = anchorM;
      }
    }
    expect(roofVerts).toBeGreaterThan(0);
    expect(wallBaseVerts).toBeGreaterThan(0);
    // For building 2 at z=45 (South), terrain drops ~22.5 m below 1900 -> yMin ~ 1877.5; skirt is -2 m below yMin
    expect(minAnchorElev).toBeLessThan(1885);

    const layer = createBuildingsLayer(footprints, pack, {
      exag: 1.0,
      mood: 'carto_alpine',
      lightTheme: false,
      snowlineEnabled: false,
      snowlineM: 2000,
    });
    expect(layer.mesh).toBeInstanceOf(THREE.Mesh);
    expect(layer.buildingCount).toBe(2);
    const mat = layer.mesh.material as THREE.ShaderMaterial;
    expect(mat.uniforms.uEmissiveStrength.value).toBe(0);

    layer.updateMood('alpenglow', false);
    expect(mat.uniforms.uEmissiveStrength.value).toBeCloseTo(0.55);

    layer.updateMood('night_ski', false);
    expect(mat.uniforms.uEmissiveStrength.value).toBeCloseTo(0.95);

    layer.updateExag(2.0);
    expect(mat.uniforms.uExag.value).toBe(2.0);

    layer.dispose();
    geometry.dispose();
  });
});

describe('weatherParticles (REQ-LIVE-04)', () => {
  it('hides on clear weather, shows mist on fog, splits snow above & rain below rainSnowLineM', () => {
    const wx = createWeatherParticlesSystem({
      widthWorld: 16,
      depthWorld: 16,
      terrainMinYM: 1480,
      terrainMaxYM: 2320,
      exag: 1.2,
    });

    wx.setWeather(makeWeather({ condition: 'clear', precipIntensity: 0, snowfallCmH: 0, rainMmH: 0 }), 1.2);
    expect(wx.group.visible).toBe(false);

    wx.setWeather(makeWeather({ condition: 'fog', precipIntensity: 0, snowfallCmH: 0, rainMmH: 0 }), 1.2);
    expect(wx.group.visible).toBe(true);
    const mistMesh = wx.group.children.find((c) => c instanceof THREE.Mesh)!;
    expect(mistMesh.visible).toBe(true);

    // Mixed elevation mountain (1480..2320 m) with rainSnowLineM = 1850 m -> BOTH snow above & rain below!
    wx.setWeather(makeWeather({ condition: 'rain', rainMmH: 3.5, precipIntensity: 0.7, rainSnowLineM: 1850 }), 1.5);
    const snowPts = wx.group.children.find((c) => c instanceof THREE.Points) as THREE.Points;
    const rainLines = wx.group.children.find((c) => c instanceof THREE.LineSegments) as THREE.LineSegments;
    expect(snowPts.visible).toBe(true);
    expect(rainLines.visible).toBe(true);
    expect(snowPts.geometry.drawRange.count).toBeGreaterThanOrEqual(300);
    expect(rainLines.geometry.drawRange.count).toBeGreaterThanOrEqual(300);
    const snowMat = snowPts.material as THREE.ShaderMaterial;
    const rainMat = rainLines.material as THREE.ShaderMaterial;
    expect(snowMat.uniforms.uSnowBotM.value).toBe(1850);
    expect(rainMat.uniforms.uRainTopM.value).toBe(1850);
    expect(snowMat.uniforms.uExag.value).toBe(1.5);

    wx.update(0.016);
    expect(snowMat.uniforms.uTime.value).toBeCloseTo(0.016);

    wx.setWeather(null, 1.5);
    expect(wx.group.visible).toBe(false);
    wx.dispose();
  });
});

describe('pinBeacon (REQ-GEO-02) & BuiltDiorama integration (REQ-LIVE-06)', () => {
  it('replaces occluding snow plane with non-occluding perimeter LineLoop rim and supports decoupled setSnowpack', () => {
    const pack = makeSyntheticPack();
    const diorama = buildDiorama(pack, '#38bdf8', {
      exag: 1.0,
      floorYWorld: 14.0,
      colorBy: 'difficulty',
      terrainMode: 'alpine_topo',
      mood: 'bluebird_snow',
      lightTheme: false,
      snowlineEnabled: false,
      snowlineM: 2000,
    });

    // Must have NO filled occluding snow plane Mesh — only terrainMesh & skirtMesh are direct Meshes in contentGroup
    const directMeshes = diorama.contentGroup.children.filter((c) => c instanceof THREE.Mesh);
    expect(directMeshes).toEqual([diorama.terrainMesh, diorama.skirtMesh]);
    expect('localSnowPlane' in diorama).toBe(false);

    // Non-occluding perimeter rim is a dashed THREE.LineLoop mounted in contentGroup
    expect(diorama.localSnowRim).toBeInstanceOf(THREE.LineLoop);
    expect(diorama.localSnowRim.material).toBeInstanceOf(THREE.LineDashedMaterial);
    expect(diorama.contentGroup.children).toContain(diorama.localSnowRim);
    expect(diorama.localSnowRim.visible).toBe(false);

    // Enabling snowline shows crisp dashed perimeter rim by default and updates shader uniforms
    diorama.setSnowline(true, 1900);
    expect(diorama.localSnowRim.visible).toBe(true);
    expect(diorama.localSnowRim.position.y).toBeCloseTo(1900 * WORLD_SCALE);
    expect(diorama.terrainMat.uniforms.uSnowlineEnabled.value).toBe(1);
    expect(diorama.terrainMat.uniforms.uSnowlineM.value).toBe(1900);

    // Explicit `showPerimeterRim = false` hides outer rim while keeping terrain isoline active
    diorama.setSnowline(true, 1950, false);
    expect(diorama.localSnowRim.visible).toBe(false);
    expect(diorama.terrainMat.uniforms.uSnowlineEnabled.value).toBe(1);
    expect(diorama.terrainMat.uniforms.uSnowlineM.value).toBe(1950);

    // Re-enabling outer rim
    diorama.setSnowline(true, 1900, true);
    expect(diorama.localSnowRim.visible).toBe(true);

    // Real Ground Snowpack (`setSnowpack`) uniform transitions — completely independent of cyan LPN!
    expect(diorama.terrainMat.uniforms.uSnowpackActive.value).toBe(0.0);

    // 0 cm -> bare ground even in bluebird_snow mood
    diorama.setSnowpack(0, 1800);
    expect(diorama.terrainMat.uniforms.uSnowpackActive.value).toBe(1.0);
    expect(diorama.terrainMat.uniforms.uSnowpackCover.value).toBe(0.0);
    expect(diorama.terrainMat.uniforms.uSnowpackBaseM.value).toBeGreaterThan(
      pack.manifest.bounds_m.terrain_max_y_m,
    );
    // Cyan LPN stays untouched!
    expect(diorama.terrainMat.uniforms.uSnowlineM.value).toBe(1900);

    // 15 cm -> light patchy snow (cover = 15/60 = 0.25), realistic base below gridElevM
    diorama.setSnowpack(15, 1800);
    expect(diorama.terrainMat.uniforms.uSnowpackActive.value).toBe(1.0);
    expect(diorama.terrainMat.uniforms.uSnowpackCover.value).toBeCloseTo(0.25, 5);
    expect(diorama.terrainMat.uniforms.uSnowpackBaseM.value).toBeCloseTo(1680, 5);

    // 90 cm -> deep snowpack blanket (cover clamped to 1.0), base pushed lower
    diorama.setSnowpack(90, 1800);
    expect(diorama.terrainMat.uniforms.uSnowpackActive.value).toBe(1.0);
    expect(diorama.terrainMat.uniforms.uSnowpackCover.value).toBe(1.0);
    expect(diorama.terrainMat.uniforms.uSnowpackBaseM.value).toBeCloseTo(1080, 5);

    // Switching mood or snowline must preserve active real ground snowpack uniforms
    diorama.setMood('alpenglow', false);
    diorama.setSnowline(true, 2100, true);
    expect(diorama.terrainMat.uniforms.uSnowpackActive.value).toBe(1.0);
    expect(diorama.terrainMat.uniforms.uSnowpackCover.value).toBe(1.0);
    expect(diorama.terrainMat.uniforms.uSnowpackBaseM.value).toBeCloseTo(1080, 5);

    // Passing `null` restores normal stylized winter rendering
    diorama.setSnowpack(null);
    expect(diorama.terrainMat.uniforms.uSnowpackActive.value).toBe(0.0);
    expect(diorama.terrainMat.uniforms.uSnowpackCover.value).toBe(1.0);
    expect(diorama.terrainMat.uniforms.uSnowpackBaseM.value).toBe(0.0);

    diorama.dispose();
  });

  it('mounts buildings, weather, pin, and localSnowRim inside contentGroup and adapts black run contrast', () => {
    const pack = makeSyntheticPack();
    const diorama = buildDiorama(pack, '#38bdf8', {
      exag: 1.0,
      floorYWorld: 14.0,
      colorBy: 'difficulty',
      terrainMode: 'alpine_topo',
      mood: 'carto_alpine',
      lightTheme: false,
      snowlineEnabled: false,
      snowlineM: 2000,
    });

    // Black run r1 on dark carto_alpine should be crisp silver-white (> 0.8)
    const runCol = diorama.runsLines.geometry.attributes.color as THREE.BufferAttribute;
    expect(runCol.getX(0)).toBeGreaterThan(0.8);

    // Switching to bright bluebird_snow flips black runs to crisp obsidian slate (< 0.15)
    diorama.setMood('bluebird_snow', false);
    expect(runCol.getX(0)).toBeLessThan(0.15);

    // Switching to night_ski gives black runs bright glowing contrast (> 0.9)
    diorama.setMood('night_ski', false);
    expect(runCol.getX(0)).toBeGreaterThan(0.9);

    // Independent per-diorama non-occluding snowline rim for Vue Live
    diorama.setSnowline(true, 1900, true);
    expect(diorama.localSnowRim.visible).toBe(true);
    expect(diorama.localSnowRim.position.y).toBeCloseTo(1900 * WORLD_SCALE);

    // Pin beacon rotates accurately with contentGroup
    diorama.contentGroup.rotation.y = Math.PI / 2;
    const pin: PinMarker3D = {
      name: 'Hôtel des Neiges',
      xM: 100,
      zM: 0,
      groundElevM: 1900,
      lat: 45.33,
      lon: 6.581,
    };
    diorama.setPin(pin, {
      pointXM: 120,
      pointZM: 15,
      pointGroundElevM: 1905,
      isSkiInSkiOut: true,
    });
    const worldPos = diorama.getPinWorldPosition(new THREE.Vector3());
    expect(worldPos).not.toBeNull();
    // Rotating (1, 19, 0) by +90 deg around Y maps to (0, 19, -1)
    expect(worldPos!.x).toBeCloseTo(0, 4);
    expect(worldPos!.z).toBeCloseTo(-1, 4);

    // Buildings & weather inside contentGroup + tickEffects & exag sync
    diorama.setBuildings([
      {
        id: 'way/99',
        polygon: [
          [-5, -5],
          [5, -5],
          [5, 5],
          [-5, 5],
        ],
        centroidXM: 0,
        centroidZM: 0,
        heightM: 7.5,
        roofStyle: 'pitched',
        buildingType: 'chalet',
        areaSqM: 100,
        hash: 0.5,
      },
    ]);
    expect(diorama.getBuildingCount()).toBe(1);
    diorama.setWeather(makeWeather());
    diorama.updateVerticalExaggeration(1.8, 14.0 * 1.8);
    expect(diorama.terrainMat.uniforms.uExag.value).toBe(1.8);
    expect(diorama.localSnowRim.position.y).toBeCloseTo(1900 * WORLD_SCALE * 1.8);

    diorama.tickEffects(0.016, 1.25);
    diorama.dispose();
  });

  it('supports independent side-by-side day, twilight, and nocturnal moods across dioramas (REQ-LIVE-07)', () => {
    const pack = makeSyntheticPack();
    const baseOpts = {
      exag: 1.0,
      floorYWorld: 14.0,
      colorBy: 'difficulty' as const,
      terrainMode: 'alpine_topo' as const,
      mood: 'carto_alpine' as const,
      lightTheme: false,
      snowlineEnabled: false,
      snowlineM: 2000,
    };
    const villageFootprint: BuildingFootprint3D[] = [
      {
        id: 'way/201',
        polygon: [
          [-6, -6],
          [6, -6],
          [6, 6],
          [-6, 6],
        ],
        centroidXM: 0,
        centroidZM: 0,
        heightM: 9.0,
        roofStyle: 'pitched',
        buildingType: 'chalet',
        areaSqM: 144,
        hash: 0.4,
      },
    ];

    const dayDiorama = buildDiorama(pack, '#38bdf8', baseOpts);
    const twilightDiorama = buildDiorama(pack, '#f59e0b', baseOpts);
    const nightDiorama = buildDiorama(pack, '#a855f7', baseOpts);

    dayDiorama.setBuildings(villageFootprint);
    twilightDiorama.setBuildings(villageFootprint);
    nightDiorama.setBuildings(villageFootprint);

    // Independently assign daytime, twilight, and nighttime live moods side-by-side
    dayDiorama.setMood('bluebird_snow', false);
    twilightDiorama.setMood('alpenglow', false);
    nightDiorama.setMood('night_ski', false);

    // Independent terrain shader uMood uniforms
    expect(dayDiorama.terrainMat.uniforms.uMood.value).toBe(atmosphereMoodToInt('bluebird_snow'));
    expect(twilightDiorama.terrainMat.uniforms.uMood.value).toBe(atmosphereMoodToInt('alpenglow'));
    expect(nightDiorama.terrainMat.uniforms.uMood.value).toBe(atmosphereMoodToInt('night_ski'));

    // Independent chalet window emissive strengths (day=0, twilight=0.55, night=0.95)
    const getBldEmissive = (d: ReturnType<typeof buildDiorama>) => {
      const bldMesh = d.contentGroup.children.find(
        (c) => c instanceof THREE.Mesh && c.name.startsWith('buildings:'),
      ) as THREE.Mesh;
      return (bldMesh.material as THREE.ShaderMaterial).uniforms.uEmissiveStrength.value;
    };
    expect(getBldEmissive(dayDiorama)).toBe(0);
    expect(getBldEmissive(twilightDiorama)).toBeCloseTo(0.55);
    expect(getBldEmissive(nightDiorama)).toBeCloseTo(0.95);

    // Independent plinth skirt color & black-run contrast (dark obsidian on day vs bright glow on night)
    expect((nightDiorama.skirtMat.uniforms.uBaseColor.value as THREE.Color).getHex()).toBe(
      0x0a1224,
    );
    expect((dayDiorama.skirtMat.uniforms.uBaseColor.value as THREE.Color).getHex()).toBe(
      0x243447,
    );
    const dayBlackR = (dayDiorama.runsLines.geometry.attributes.color as THREE.BufferAttribute).getX(0);
    const nightBlackR = (nightDiorama.runsLines.geometry.attributes.color as THREE.BufferAttribute).getX(0);
    expect(dayBlackR).toBeLessThan(0.15);
    expect(nightBlackR).toBeGreaterThan(0.9);

    dayDiorama.dispose();
    twilightDiorama.dispose();
    nightDiorama.dispose();
  });

  it('engraves exag-invariant plinth strata, anchors true skiable summit, and supports opt-in refined hover hairline (REQ-3D-11..12)', () => {
    const pack = makeSyntheticPack();
    const diorama = buildDiorama(pack, '#38bdf8', {
      exag: 1.0,
      floorYWorld: 14.0,
      colorBy: 'difficulty',
      terrainMode: 'alpine_topo',
      mood: 'carto_alpine',
      lightTheme: false,
      snowlineEnabled: true,
      snowlineM: 1850,
    });

    // 1. Skirt geometry carries exact real metric `aElevM` attribute (invariant under `exag`)
    const aElevBefore = diorama.skirtMesh.geometry.attributes.aElevM as THREE.BufferAttribute;
    expect(aElevBefore).toBeDefined();
    expect(aElevBefore.count).toBe(diorama.skirtMesh.geometry.attributes.position.count);
    let maxSkirtElevBefore = -Infinity;
    for (let i = 0; i < aElevBefore.count; i++) {
      maxSkirtElevBefore = Math.max(maxSkirtElevBefore, aElevBefore.getX(i));
    }
    expect(maxSkirtElevBefore).toBeCloseTo(2320, 1);

    // Exaggeration scales world Y while preserving exact real metric `aElevM` on the skirt!
    diorama.updateVerticalExaggeration(2.0, 14.0 * 2.0);
    const aElevAfter = diorama.skirtMesh.geometry.attributes.aElevM as THREE.BufferAttribute;
    let maxSkirtElevAfter = -Infinity;
    for (let i = 0; i < aElevAfter.count; i++) {
      maxSkirtElevAfter = Math.max(maxSkirtElevAfter, aElevAfter.getX(i));
    }
    expect(maxSkirtElevAfter).toBeCloseTo(2320, 1);

    // 2. Plinth strata origin updates cleanly for Base Aligned vs Absolute Altitude
    expect(diorama.skirtMat.uniforms.uStrataBaseM.value).toBe(0.0);
    diorama.setStrataBase(pack.manifest.bounds_m.skiable_min_y_m);
    expect(diorama.skirtMat.uniforms.uStrataBaseM.value).toBe(1550);
    diorama.setStrataBase(0);
    expect(diorama.skirtMat.uniforms.uStrataBaseM.value).toBe(0);

    // 3. True skiable summit computed from runs/lifts on heightmap (`r1` top at (0, -400) -> 2100 m)
    // Terrain rises linearly from z=+800 (1500m) to z=-800 (2300m) + x*5/200 -> at (0, -400): 1500 + 0.75*800 = 2100 m!
    expect(diorama.summitPointLocal.xM).toBeCloseTo(0, 1);
    expect(diorama.summitPointLocal.zM).toBeCloseTo(-400, 1);
    expect(diorama.summitPointLocal.elevM).toBeCloseTo(2100, 1);

    // Summit anchor scales with `exag` and rotates cleanly with `contentGroup`
    const summitAt2x = diorama.getSummitWorldPosition(new THREE.Vector3());
    expect(summitAt2x.y).toBeGreaterThan(2100 * WORLD_SCALE * 2.0);
    diorama.contentGroup.rotation.y = Math.PI / 2;
    const summitRotated = diorama.getSummitWorldPosition(new THREE.Vector3());
    // Local (0, y, -4) rotated +90 deg around Y maps to (-4, y, 0)
    expect(summitRotated.x).toBeCloseTo(-4.0, 2);
    expect(summitRotated.z).toBeCloseTo(0.0, 2);

    // Fallback when runs & lifts are empty -> picks max heightmap vertex (2320 m at North-East corner)
    const emptyPack: Loaded3DPack = {
      ...pack,
      vectors: {
        ...pack.vectors,
        runs: [],
        lifts: [],
      },
    };
    const fallbackSummit = computeSkiableSummitPoint(emptyPack);
    expect(fallbackSummit.elevM).toBeCloseTo(2320, 1);
    expect(fallbackSummit.xM).toBeCloseTo(800, 1);
    expect(fallbackSummit.zM).toBeCloseTo(-800, 1);

    // 4. Opt-in cross-mountain synchronized ~1.5 px hover hairline updates BOTH terrain & skirt without affecting LPN
    expect(diorama.terrainMat.uniforms.uHoverElevM.value).toBe(-1.0);
    expect(diorama.skirtMat.uniforms.uHoverElevM.value).toBe(-1.0);

    diorama.setHoverElevation(2050);
    expect(diorama.terrainMat.uniforms.uHoverElevM.value).toBe(2050);
    expect(diorama.skirtMat.uniforms.uHoverElevM.value).toBe(2050);
    expect(diorama.terrainMat.uniforms.uSnowlineM.value).toBe(1850); // cyan LPN preserved!

    diorama.setHoverElevation(null);
    expect(diorama.terrainMat.uniforms.uHoverElevM.value).toBe(-1.0);
    expect(diorama.skirtMat.uniforms.uHoverElevM.value).toBe(-1.0);

    diorama.dispose();
  });

  it('pinBeacon clears cleanly when setPin(null) is called', () => {
    const beacon = createPinBeaconSystem(1.0);
    beacon.setPin({
      name: 'Chalet Blanc',
      xM: 10,
      zM: 20,
      groundElevM: 1800,
      lat: 45.33,
      lon: 6.58,
    });
    expect(beacon.group.visible).toBe(true);
    beacon.update(2.0);
    beacon.setPin(null);
    expect(beacon.group.visible).toBe(false);
    expect(beacon.getPinWorldPosition(new THREE.Vector3())).toBeNull();
    beacon.dispose();
  });

  it('binds NearestFilter 16-bit heightmap, LinearFilter ReliefMap, Exolune B-Spline/shadow shader & quality profiles (REQ-REND-01..03, REQ-PERF-01..02)', () => {
    const pack = makeSyntheticPack();
    const balancedProfile = resolveQualityProfile('balanced', 'balanced', 1, false);
    const ecoProfile = resolveQualityProfile('eco', 'balanced', 1, false);
    const highProfile = resolveQualityProfile('high', 'high', 1, false);

    const diorama = buildDiorama(pack, '#38bdf8', {
      exag: 1.0,
      floorYWorld: 14.0,
      colorBy: 'difficulty',
      terrainMode: 'alpine_topo',
      mood: 'bluebird_snow',
      lightTheme: false,
      snowlineEnabled: true,
      snowlineM: 1850,
      qualityProfile: balancedProfile,
    });

    // 1. Critical WebGL DataTexture invariants (`NearestFilter` for 16-bit RG8 heightmap, `LinearFilter` for ReliefMap, `flipY = false`)
    expect(diorama.heightmapTex).toBeInstanceOf(THREE.DataTexture);
    expect(diorama.heightmapTex.minFilter).toBe(THREE.NearestFilter);
    expect(diorama.heightmapTex.magFilter).toBe(THREE.NearestFilter);
    expect(diorama.heightmapTex.wrapS).toBe(THREE.ClampToEdgeWrapping);
    expect(diorama.heightmapTex.wrapT).toBe(THREE.ClampToEdgeWrapping);
    expect(diorama.heightmapTex.flipY).toBe(false);

    expect(diorama.reliefMapTex).toBeInstanceOf(THREE.DataTexture);
    expect(diorama.reliefMapTex.minFilter).toBe(THREE.LinearFilter);
    expect(diorama.reliefMapTex.magFilter).toBe(THREE.LinearFilter);
    expect(diorama.reliefMapTex.wrapS).toBe(THREE.ClampToEdgeWrapping);
    expect(diorama.reliefMapTex.wrapT).toBe(THREE.ClampToEdgeWrapping);
    expect(diorama.reliefMapTex.flipY).toBe(false);

    expect(diorama.reliefBakeMs).toBeGreaterThanOrEqual(0);
    expect(diorama.terrainMat.uniforms.uHasHeightTex.value).toBe(1);
    expect(diorama.terrainMat.uniforms.uHeightmapTex.value).toBe(diorama.heightmapTex);
    expect(diorama.terrainMat.uniforms.uReliefMapTex.value).toBe(diorama.reliefMapTex);
    expect((diorama.terrainMat.uniforms.uGridSize.value as THREE.Vector2).x).toBe(9);
    expect((diorama.terrainMat.uniforms.uGridSize.value as THREE.Vector2).y).toBe(9);
    expect(diorama.terrainMat.uniforms.uHeightTexMinM.value).toBeCloseTo(1480, 1);
    expect(diorama.terrainMat.uniforms.uHeightTexMaxM.value).toBeCloseTo(2320, 1);

    // 2. Exolune GLSL shader features present alongside sRGB fog & Pass 2 overlays
    const frag = diorama.terrainMat.fragmentShader;
    expect(frag).toContain('evalBsplineSurface');
    expect(frag).toContain('computeHorizonShadow');
    expect(frag).toContain('filmCurve');
    expect(frag).toContain('linearToSrgb');
    expect(frag).toContain('uReliefMapTex');
    expect(frag).toContain('uHeightmapTex');

    // 3. Quality profile hot-swapping updates shader uniforms & particle budgets dynamically
    expect(diorama.terrainMat.uniforms.uQualityLevel.value).toBe(1);
    expect(diorama.terrainMat.uniforms.uBsplineMode.value).toBe(1);
    expect(diorama.terrainMat.uniforms.uShadowSteps.value).toBe(6);

    diorama.setWeather(makeWeather({ condition: 'heavy_snow', precipIntensity: 1.0 }));
    expect(diorama.hasActiveEffects()).toBe(true);

    diorama.setQualityProfile(ecoProfile);
    expect(diorama.terrainMat.uniforms.uQualityLevel.value).toBe(0);
    expect(diorama.terrainMat.uniforms.uBsplineMode.value).toBe(0);
    expect(diorama.terrainMat.uniforms.uShadowSteps.value).toBe(0);

    diorama.setQualityProfile(highProfile);
    expect(diorama.terrainMat.uniforms.uQualityLevel.value).toBe(2);
    expect(diorama.terrainMat.uniforms.uBsplineMode.value).toBe(2);
    expect(diorama.terrainMat.uniforms.uShadowSteps.value).toBe(10);

    // 4. Render-on-Demand `hasActiveEffects()` settles to `false` when clear weather & no pin
    diorama.setWeather(null);
    expect(diorama.hasActiveEffects()).toBe(false);
    diorama.setPin({
      name: 'Hotel Summit',
      xM: 0,
      zM: 0,
      groundElevM: 1900,
      lat: 45.33,
      lon: 6.58,
    });
    expect(diorama.hasActiveEffects()).toBe(true);
    diorama.setPin(null);
    expect(diorama.hasActiveEffects()).toBe(false);

    diorama.dispose();
  });

  it('supports Phase 2 turbulent weather volume override, wet rain specular, altitude haze & instanced conifer forest caps (REQ-REND-04..06)', () => {
    // 1. WeatherParticles wind-gust turbulence, storm mist & FPV volume override
    const wx = createWeatherParticlesSystem({
      widthWorld: 20,
      depthWorld: 20,
      terrainMinYM: 1480,
      terrainMaxYM: 2320,
      exag: 1.0,
    });
    wx.setWeather(
      makeWeather({ condition: 'storm', windSpeedKmh: 55, precipIntensity: 0.9, rainMmH: 4.0 }),
      1.0,
    );
    const snowPts = wx.group.children.find((c) => c instanceof THREE.Points) as THREE.Points;
    const rainLines = wx.group.children.find((c) => c instanceof THREE.LineSegments) as THREE.LineSegments;
    const mistMesh = wx.group.children.find((c) => c instanceof THREE.Mesh) as THREE.Mesh;
    const snowMat = snowPts.material as THREE.ShaderMaterial;
    const rainMat = rainLines.material as THREE.ShaderMaterial;
    expect(mistMesh.visible).toBe(true);
    expect(snowMat.uniforms.uGustStrength.value).toBeGreaterThan(1.0);
    expect(rainMat.uniforms.uGustStrength.value).toBeGreaterThan(1.0);

    // Near-camera FPV volume override centers & shrinks snow/rain volume cleanly
    wx.setVolumeOverride([3.5, -4.2], 2.4);
    expect((snowMat.uniforms.uVolumeCenterXZ.value as THREE.Vector2).x).toBeCloseTo(3.5);
    expect((snowMat.uniforms.uVolumeCenterXZ.value as THREE.Vector2).y).toBeCloseTo(-4.2);
    expect((snowMat.uniforms.uVolumeSizeXZ.value as THREE.Vector2).x).toBeCloseTo(2.4);
    expect((rainMat.uniforms.uVolumeSizeXZ.value as THREE.Vector2).y).toBeCloseTo(2.4);

    wx.setVolumeOverride(null);
    expect((snowMat.uniforms.uVolumeCenterXZ.value as THREE.Vector2).x).toBe(0);
    expect((snowMat.uniforms.uVolumeSizeXZ.value as THREE.Vector2).x).toBe(20);
    wx.dispose();

    // 2. BuiltDiorama wet rain specular (`uRainWetness`), altitude haze & instanced conifer forest
    const pack = makeSyntheticPack();
    const diorama = buildDiorama(pack, '#38bdf8', {
      exag: 1.0,
      floorYWorld: 14.0,
      colorBy: 'difficulty',
      terrainMode: 'alpine_topo',
      mood: 'bluebird_snow',
      lightTheme: false,
      snowlineEnabled: true,
      snowlineM: 1850,
      forestBudget: 400,
    });

    expect(diorama.terrainMat.fragmentShader).toContain('uRainWetness');
    expect(diorama.terrainMat.fragmentShader).toContain('altFogScale');
    expect(diorama.terrainMat.uniforms.uRainWetness.value).toBe(0.0);

    // Instanced conifer forest mounted inside contentGroup, hidden in carto_alpine, capped dynamically
    const forestMesh = diorama.contentGroup.children.find(
      (c) => c instanceof THREE.InstancedMesh,
    ) as THREE.InstancedMesh | undefined;
    expect(forestMesh).toBeDefined();
    expect(forestMesh!.visible).toBe(true);
    expect(diorama.getForestCount()).toBeGreaterThan(0);

    diorama.setMood('carto_alpine', false);
    expect(forestMesh!.visible).toBe(false);
    expect(diorama.getForestCount()).toBe(0);

    diorama.setMood('bluebird_snow', false);
    expect(forestMesh!.visible).toBe(true);
    diorama.setForestCap(0);
    expect(forestMesh!.visible).toBe(false);
    diorama.setForestCap(25);
    expect(forestMesh!.visible).toBe(true);
    expect(diorama.getForestCount()).toBeLessThanOrEqual(25);

    // Rain / storm drives `uRainWetness`; clear / null resets to 0
    diorama.setWeather(makeWeather({ condition: 'rain', rainMmH: 3.5, windSpeedKmh: 30 }));
    expect(diorama.terrainMat.uniforms.uRainWetness.value).toBeGreaterThan(0.5);
    expect(diorama.hasActiveEffects()).toBe(true);

    diorama.setWeather(null);
    expect(diorama.terrainMat.uniforms.uRainWetness.value).toBe(0.0);
    expect(diorama.hasActiveEffects()).toBe(false);

    diorama.dispose();
  });

  it('builds Phase 3 1-draw-call alpine chalets with 0.75 m eaves overhangs, closed gables, L-roofs, minHeightM, synthetic lift stations & real roof snowpack coupling (REQ-BLD-07..08)', () => {
    const pack = makeSyntheticPack();
    const footprints: BuildingFootprint3D[] = [
      {
        id: 'way/chalet-gable',
        polygon: [
          [-10, -5],
          [10, -5],
          [10, 5],
          [-10, 5],
        ],
        centroidXM: 0,
        centroidZM: 0,
        heightM: 10.5,
        roofStyle: 'pitched',
        buildingType: 'chalet',
        areaSqM: 200,
        hash: 0.2,
        levels: 3,
        roofShape: 'gabled',
        roofHeightM: 3.0,
        wallMat: 'timber',
        roofColor: '#3d4554',
      },
      {
        id: 'way/terrace-part',
        polygon: [
          [20, -4],
          [32, -4],
          [32, 4],
          [20, 4],
        ],
        centroidXM: 26,
        centroidZM: 0,
        heightM: 14.0,
        minHeightM: 4.5,
        roofStyle: 'pitched',
        buildingType: 'hotel',
        areaSqM: 96,
        hash: 0.55,
        roofShape: 'hipped',
        wallMat: 'plaster',
      },
      {
        id: 'way/l-chalet',
        // Non-convex 6-vertex L-shaped chalet footprint
        polygon: [
          [-40, -10],
          [-22, -10],
          [-22, -2],
          [-32, -2],
          [-32, 8],
          [-40, 8],
        ],
        centroidXM: -33,
        centroidZM: -3,
        heightM: 9.5,
        roofStyle: 'pitched',
        buildingType: 'chalet',
        areaSqM: 224,
        hash: 0.78,
        wallMat: 'stone',
      },
    ];

    // 1. Merged single BufferGeometry includes 0.75 m eave overhang beyond wall footprint,
    //    elevated minHeightM part, L-roof, and 2 synthetic gondola terminal stations!
    const { geometry, count, syntheticStationCount } = buildMergedBuildingsGeometry(
      footprints,
      pack,
      pack.vectors.lifts,
    );
    expect(count).toBe(3);
    expect(syntheticStationCount).toBe(2); // Gondola Express base & top terminals (far from buildings)

    const pos = geometry.attributes.position as THREE.BufferAttribute;
    const data = geometry.attributes.aBuildingData as THREE.BufferAttribute;
    const anchors = geometry.attributes.aElevAnchor as THREE.BufferAttribute;
    const archMeta = geometry.attributes.aArchMeta as THREE.BufferAttribute;
    expect(archMeta).toBeDefined();

    // Verify chalet-gable roof extends ~0.75 m beyond wall bounds (x = ±10 m -> ±10.75 m -> world ±0.1075)
    let maxChaletRoofX = -Infinity;
    let foundElevatedPart = false;
    for (let i = 0; i < pos.count; i++) {
      const xM = pos.getX(i) / WORLD_SCALE;
      const zM = pos.getZ(i) / WORLD_SCALE;
      const isRoof = data.getX(i);
      const minH = archMeta.getZ(i);
      if (isRoof > 0.5 && Math.abs(zM) < 8 && Math.abs(xM) < 15) {
        if (xM > maxChaletRoofX) maxChaletRoofX = xM;
      }
      if (minH > 4.0 && anchors.getY(i) >= 4.4) {
        foundElevatedPart = true;
      }
    }
    expect(maxChaletRoofX).toBeGreaterThan(10.5);
    expect(foundElevatedPart).toBe(true);
    geometry.dispose();

    // 2. Real Ground Snowpack coupling on roofs via BuiltDiorama (`setSnowpack` <-> `setBuildings` in any order!)
    const diorama = buildDiorama(pack, '#38bdf8', {
      exag: 1.0,
      floorYWorld: 14.0,
      colorBy: 'difficulty',
      terrainMode: 'alpine_topo',
      mood: 'bluebird_snow',
      lightTheme: false,
      snowlineEnabled: true,
      snowlineM: 1850,
    });

    // Apply 0 cm summer snowpack BEFORE buildings load lazily
    diorama.setSnowpack(0, 1800);
    diorama.setBuildings(footprints);
    expect(diorama.getBuildingCount()).toBe(3);

    const bldMesh = diorama.contentGroup.children.find(
      (c) => c instanceof THREE.Mesh && c.name.startsWith('buildings:'),
    ) as THREE.Mesh;
    expect(bldMesh).toBeDefined();
    const bldMat = bldMesh.material as THREE.ShaderMaterial;

    // Lazy-loaded buildings immediately inherit 0 cm bare summer roof state!
    expect(bldMat.uniforms.uSnowpackActive.value).toBe(1.0);
    expect(bldMat.uniforms.uSnowpackCover.value).toBe(0.0);
    expect(bldMat.fragmentShader).toContain('filmCurve');
    expect(bldMat.fragmentShader).toContain('linearToSrgb');
    expect(bldMat.fragmentShader).toContain('uSnowpackCover');
    expect(bldMat.fragmentShader).toContain('eaveAO');

    // v2.1 Architectural Maquette (`REQ-MAQ-01`, `REQ-MAQ-03`): strictly 100% matte (zero plastic specular/rim/bump noise)
    expect(bldMat.fragmentShader).not.toContain('glassSpec');
    expect(diorama.terrainMat.fragmentShader).not.toContain('specCol');
    expect(diorama.terrainMat.fragmentShader).not.toContain('wetSpec');
    expect(diorama.terrainMat.fragmentShader).not.toContain('rimCol');
    expect(diorama.terrainMat.fragmentShader).not.toContain('microGrad');
    expect(diorama.terrainMat.fragmentShader).toContain('evalBsplineSurface');
    expect(diorama.terrainMat.fragmentShader).toContain('computeHorizonShadow');
    expect(diorama.terrainMat.fragmentShader).toContain('filmCurve');

    // Updating snowpack to 90 cm winter immediately snow-covers chalet roofs
    diorama.setSnowpack(90, 1800);
    expect(bldMat.uniforms.uSnowpackActive.value).toBe(1.0);
    expect(bldMat.uniforms.uSnowpackCover.value).toBe(1.0);

    // Clearing snowpack restores stylized default
    diorama.setSnowpack(null);
    expect(bldMat.uniforms.uSnowpackActive.value).toBe(0.0);

    diorama.dispose();
  });
});
