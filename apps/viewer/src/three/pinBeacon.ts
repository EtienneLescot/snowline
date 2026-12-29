// 3D Geocoded Address / Hotel Pin Beacon (`REQ-GEO-02`).
// Mounted inside `diorama.contentGroup` so it rotates with `recommended_bearing_deg`
// and scales cleanly with vertical exaggeration `exag`.
// Features:
// - Glowing coral-rose vertical stem + luminous orb head (distinct from cyan run-profile cursor)
// - Dual pulsing concentric ground rings (inner anchor ring + expanding radar pulse ring)
// - Optional dashed connector line from the pin to the nearest ski run point (emerald if ski-in/ski-out)

import * as THREE from 'three';
import type { PinMarker3D } from '../types';

const WORLD_SCALE = 0.01;
const PIN_STEM_HEIGHT_M = 58.0; // Clear visibility from both village close-up and resort overview
const CONNECTOR_ARC_POINTS = 16;

export type PinConnectorTarget =
  | { xM: number; zM: number; groundElevM: number; isSkiInSkiOut?: boolean }
  | { pointXM: number; pointZM: number; pointGroundElevM: number; isSkiInSkiOut?: boolean };

export interface PinBeaconSystem {
  group: THREE.Group;
  setPin: (pin: PinMarker3D | null, nearestRunEnu?: PinConnectorTarget | null) => void;
  updateExag: (exag: number) => void;
  update: (elapsedSec: number) => void;
  getPinWorldPosition: (out: THREE.Vector3) => THREE.Vector3 | null;
  dispose: () => void;
}

function normalizeConnectorTarget(
  target: PinConnectorTarget | null | undefined,
): { xM: number; zM: number; groundElevM: number; isSkiInSkiOut: boolean } | null {
  if (!target) return null;
  if ('pointXM' in target) {
    return {
      xM: target.pointXM,
      zM: target.pointZM,
      groundElevM: target.pointGroundElevM,
      isSkiInSkiOut: Boolean(target.isSkiInSkiOut),
    };
  }
  return {
    xM: target.xM,
    zM: target.zM,
    groundElevM: target.groundElevM,
    isSkiInSkiOut: Boolean(target.isSkiInSkiOut),
  };
}

export function createPinBeaconSystem(initialExag: number): PinBeaconSystem {
  const group = new THREE.Group();
  group.name = 'pin-beacon';
  group.visible = false;

  // Sub-group positioned at pin ground anchor `(xWorld, groundElevWorld, zWorld)`
  const markerAnchor = new THREE.Group();
  group.add(markerAnchor);

  const stemHeightWorld = PIN_STEM_HEIGHT_M * WORLD_SCALE;

  // 1. Ground anchor dot
  const footGeo = new THREE.CylinderGeometry(0.14, 0.22, 0.08, 16);
  const footMat = new THREE.MeshBasicMaterial({ color: 0xf43f5e });
  const footMesh = new THREE.Mesh(footGeo, footMat);
  footMesh.position.y = 0.04;
  markerAnchor.add(footMesh);

  // 2. Vertical glowing pin stem
  const stemGeo = new THREE.CylinderGeometry(0.045, 0.045, stemHeightWorld, 10);
  const stemMat = new THREE.MeshBasicMaterial({
    color: 0xfda4af,
    transparent: true,
    opacity: 0.92,
  });
  const stemMesh = new THREE.Mesh(stemGeo, stemMat);
  stemMesh.position.y = stemHeightWorld * 0.5;
  markerAnchor.add(stemMesh);

  // 3. Glowing coral-rose pin head + outer luminous halo
  const headGeo = new THREE.SphereGeometry(0.28, 20, 16);
  const headMat = new THREE.MeshBasicMaterial({ color: 0xf43f5e });
  const headMesh = new THREE.Mesh(headGeo, headMat);
  headMesh.position.y = stemHeightWorld;
  markerAnchor.add(headMesh);

  const haloGeo = new THREE.SphereGeometry(0.46, 16, 12);
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0xfb7185,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  const haloMesh = new THREE.Mesh(haloGeo, haloMat);
  haloMesh.position.y = stemHeightWorld;
  markerAnchor.add(haloMesh);

  // 4. Concentric ground rings (static inner ring + pulsing outer radar ring)
  const innerRingGeo = new THREE.RingGeometry(0.24, 0.36, 36);
  innerRingGeo.rotateX(-Math.PI / 2);
  const innerRingMat = new THREE.MeshBasicMaterial({
    color: 0xf43f5e,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const innerRing = new THREE.Mesh(innerRingGeo, innerRingMat);
  innerRing.position.y = 0.05;
  markerAnchor.add(innerRing);

  const pulseRingGeo = new THREE.RingGeometry(0.32, 0.44, 40);
  pulseRingGeo.rotateX(-Math.PI / 2);
  const pulseRingMat = new THREE.MeshBasicMaterial({
    color: 0xfb7185,
    transparent: true,
    opacity: 0.65,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const pulseRing = new THREE.Mesh(pulseRingGeo, pulseRingMat);
  pulseRing.position.y = 0.06;
  markerAnchor.add(pulseRing);

  // 5. Optional dashed connector line to nearest ski run point (pre-allocated buffer, 0 alloc on exag update)
  const connectorPositions = new Float32Array(CONNECTOR_ARC_POINTS * 3);
  const connectorGeo = new THREE.BufferGeometry();
  connectorGeo.setAttribute('position', new THREE.BufferAttribute(connectorPositions, 3));
  const connectorMat = new THREE.LineDashedMaterial({
    color: 0x38bdf8,
    dashSize: 0.28,
    gapSize: 0.16,
    transparent: true,
    opacity: 0.92,
  });
  const connectorLine = new THREE.Line(connectorGeo, connectorMat);
  connectorLine.visible = false;
  group.add(connectorLine);

  // Target dot on the nearest run endpoint
  const targetDotGeo = new THREE.SphereGeometry(0.18, 12, 10);
  const targetDotMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const targetDot = new THREE.Mesh(targetDotGeo, targetDotMat);
  targetDot.visible = false;
  group.add(targetDot);

  let currentPin: PinMarker3D | null = null;
  let currentTarget: { xM: number; zM: number; groundElevM: number; isSkiInSkiOut: boolean } | null =
    null;
  let currentExag = initialExag;

  const syncGeometryToExag = () => {
    if (!currentPin) return;

    const pinY = currentPin.groundElevM * WORLD_SCALE * currentExag;
    markerAnchor.position.set(currentPin.xM * WORLD_SCALE, pinY, currentPin.zM * WORLD_SCALE);

    if (currentTarget) {
      const dist2d = Math.hypot(
        currentTarget.xM - currentPin.xM,
        currentTarget.zM - currentPin.zM,
      );
      // Gentle arch clearance (+5 m..+28 m) so connector stays readable above uneven slope terrain
      const archBoostM = Math.min(28.0, Math.max(5.0, dist2d * 0.08));
      const posAttr = connectorGeo.attributes.position as THREE.BufferAttribute;

      for (let i = 0; i < CONNECTOR_ARC_POINTS; i++) {
        const t = i / (CONNECTOR_ARC_POINTS - 1);
        const xM = currentPin.xM + (currentTarget.xM - currentPin.xM) * t;
        const zM = currentPin.zM + (currentTarget.zM - currentPin.zM) * t;
        const baseY =
          currentPin.groundElevM + (currentTarget.groundElevM - currentPin.groundElevM) * t;
        const liftM = 3.5 + Math.sin(t * Math.PI) * archBoostM;
        posAttr.setXYZ(
          i,
          xM * WORLD_SCALE,
          (baseY + liftM) * WORLD_SCALE * currentExag,
          zM * WORLD_SCALE,
        );
      }
      posAttr.needsUpdate = true;
      connectorLine.computeLineDistances();
      connectorLine.visible = true;

      const accentHex = currentTarget.isSkiInSkiOut ? 0x10b981 : 0x38bdf8;
      connectorMat.color.setHex(accentHex);
      targetDotMat.color.setHex(accentHex);
      targetDot.position.set(
        currentTarget.xM * WORLD_SCALE,
        (currentTarget.groundElevM + 4.0) * WORLD_SCALE * currentExag,
        currentTarget.zM * WORLD_SCALE,
      );
      targetDot.visible = true;
    } else {
      connectorLine.visible = false;
      targetDot.visible = false;
    }
  };

  const setPin = (pin: PinMarker3D | null, nearestRunEnu?: PinConnectorTarget | null) => {
    currentPin = pin;
    currentTarget = normalizeConnectorTarget(nearestRunEnu);
    if (!pin) {
      group.visible = false;
      connectorLine.visible = false;
      targetDot.visible = false;
      return;
    }
    group.visible = true;
    syncGeometryToExag();
  };

  const updateExag = (exag: number) => {
    currentExag = exag;
    if (currentPin) syncGeometryToExag();
  };

  const update = (elapsedSec: number) => {
    if (!currentPin) return;
    // Smooth rhythmic pulsing halo & expanding concentric ground ring (0 allocations!)
    const breath = 0.5 + 0.5 * Math.sin(elapsedSec * 3.2);
    const haloScale = 0.92 + breath * 0.38;
    haloMesh.scale.setScalar(haloScale);
    haloMat.opacity = 0.2 + breath * 0.28;

    innerRingMat.opacity = 0.5 + breath * 0.4;

    const cycle = (elapsedSec * 0.65) % 1;
    const ringScale = 1.0 + cycle * 2.2;
    pulseRing.scale.setScalar(ringScale);
    pulseRingMat.opacity = (1.0 - cycle) * 0.72;
  };

  const getPinWorldPosition = (out: THREE.Vector3): THREE.Vector3 | null => {
    if (!currentPin) return null;
    markerAnchor.updateWorldMatrix(true, false);
    return out.setFromMatrixPosition(markerAnchor.matrixWorld);
  };

  const dispose = () => {
    footGeo.dispose();
    footMat.dispose();
    stemGeo.dispose();
    stemMat.dispose();
    headGeo.dispose();
    headMat.dispose();
    haloGeo.dispose();
    haloMat.dispose();
    innerRingGeo.dispose();
    innerRingMat.dispose();
    pulseRingGeo.dispose();
    pulseRingMat.dispose();
    connectorGeo.dispose();
    connectorMat.dispose();
    targetDotGeo.dispose();
    targetDotMat.dispose();
  };

  return {
    group,
    setPin,
    updateExag,
    update,
    getPinWorldPosition,
    dispose,
  };
}
