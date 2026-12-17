/** Static savanna landmarks, merged onto a handful of shared materials. */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { colliders, terrainHeight } from './terrain';
import { BONE_FLATS, OASIS_BRIDGE, RUINS } from './zones';

export interface LandmarkProp {
  id: string;
  name: string;
  x: number;
  z: number;
  kind: 'pot' | 'brazier' | 'chime';
  mesh: THREE.Object3D;
  pulse: number;
  lit?: boolean;
}

const WOOD = new THREE.MeshStandardMaterial({ color: 0x6b4428, roughness: 0.9, metalness: 0 });
const HIDE = new THREE.MeshStandardMaterial({ color: 0x8a5a32, roughness: 0.92, metalness: 0, side: THREE.DoubleSide });
const STONE = new THREE.MeshStandardMaterial({ color: 0xc48a62, roughness: 0.94, metalness: 0, vertexColors: true });
const BONE = new THREE.MeshStandardMaterial({ color: 0xe6d7b8, roughness: 0.78, metalness: 0, vertexColors: true });
const LAMP = new THREE.MeshBasicMaterial({ color: 0xffc56a });
const REED = new THREE.MeshStandardMaterial({ color: 0x6e7a38, roughness: 0.9, metalness: 0, vertexColors: true });

function yAt(x: number, z: number, lift = 0): number {
  return terrainHeight(x, z) + lift;
}

function put(geo: THREE.BufferGeometry, x: number, y: number, z: number, rotY = 0): THREE.BufferGeometry {
  geo.rotateY(rotY);
  geo.translate(x, y, z);
  return geo;
}

function tint(geo: THREE.BufferGeometry, color: THREE.Color, vary = 0.08): void {
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const n = 1 - vary + ((i * 17) % 10) * (vary / 5);
    colors[i * 3] = color.r * n;
    colors[i * 3 + 1] = color.g * n;
    colors[i * 3 + 2] = color.b * n;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

function cyl(r0: number, r1: number, h: number, seg = 6): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(r0, r1, h, seg);
}

function solid(geos: THREE.BufferGeometry[], material: THREE.Material): THREE.Mesh | null {
  const parts = geos.filter(Boolean).map((geo) => (geo.getIndex() ? geo.toNonIndexed() : geo));
  if (!parts.length) return null;
  const merged = mergeGeometries(parts, false);
  if (!merged) return null;
  merged.computeVertexNormals();
  const mesh = new THREE.Mesh(merged, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function block(radius: number, x: number, z: number): void {
  colliders.push({ kind: 'cyl', x, z, r: radius });
}

export interface LandmarkKit {
  props: LandmarkProp[];
  /** Signal brazier flame and smoke. Hidden until someone lights it. */
  brazierFlame: THREE.Group;
  brazierSmoke: THREE.Points;
  embers: THREE.Points;
}

export function buildLandmarks(scene: THREE.Scene, bannerTime: { value: number }): LandmarkKit {
  const wood: THREE.BufferGeometry[] = [];
  const hide: THREE.BufferGeometry[] = [];
  const stone: THREE.BufferGeometry[] = [];
  const bone: THREE.BufferGeometry[] = [];
  const lamps: THREE.BufferGeometry[] = [];

  addCrossing(wood, stone, lamps, bannerTime, scene);
  addCamp(wood, hide, scene);
  addOverlook(wood, stone);
  addRuins(stone);
  addBoneFlats(bone);
  addOasis(wood, stone, scene);

  for (const geo of stone) tint(geo, new THREE.Color(0xc48a62));
  for (const geo of bone) tint(geo, new THREE.Color(0xe7d8b8), 0.06);

  for (const mesh of [
    solid(wood, WOOD),
    solid(hide, HIDE),
    solid(stone, STONE),
    solid(bone, BONE),
    solid(lamps, LAMP),
  ]) {
    if (mesh) scene.add(mesh);
  }

  const props: LandmarkProp[] = [];
  const pot = new THREE.Mesh(new THREE.SphereGeometry(0.34, 8, 6), HIDE);
  pot.scale.set(1.1, 0.72, 1.1);
  pot.position.set(-142, yAt(-142, 18, 0.28), 18);
  pot.castShadow = true;
  pot.userData.pick = { kind: 'prop', id: 'pot', name: 'Bristle cook-pot' };
  scene.add(pot);
  props.push({ id: 'pot', name: 'Bristle cook-pot', x: -142, z: 18, kind: 'pot', mesh: pot, pulse: 0 });
  block(0.4, -142, 18);

  const brazier = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 0.34, 8), STONE);
  const bx = 86;
  const bz = -146;
  brazier.position.set(bx, yAt(bx, bz, 0.2), bz);
  brazier.castShadow = true;
  brazier.userData.pick = { kind: 'prop', id: 'brazier', name: 'Signal brazier' };
  scene.add(brazier);
  const flame = new THREE.Group();
  flame.position.set(0, 0.28, 0);
  flame.visible = false;
  const flameMat = new THREE.MeshBasicMaterial({
    color: 0xff8a3a,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  for (let i = 0; i < 3; i++) {
    const geo = new THREE.PlaneGeometry(0.55, 0.9);
    geo.translate(0, 0.55, 0);
    const mesh = new THREE.Mesh(geo, flameMat);
    mesh.rotation.y = (i / 3) * Math.PI;
    flame.add(mesh);
  }
  brazier.add(flame);
  const smoke = makeSmoke(0, 1.1, 0);
  smoke.visible = false;
  brazier.add(smoke);
  props.push({ id: 'brazier', name: 'Signal brazier', x: bx, z: bz, kind: 'brazier', mesh: brazier, pulse: 0, lit: false });
  block(0.55, bx, bz);

  const chime = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.7, 0.1), STONE);
  const cx = RUINS.x + 3.2;
  const cz = RUINS.z - 1.4;
  chime.position.set(cx, yAt(cx, cz, 1.35), cz);
  chime.castShadow = true;
  chime.userData.pick = { kind: 'prop', id: 'chime', name: 'Sunstone chime' };
  scene.add(chime);
  props.push({ id: 'chime', name: 'Sunstone chime', x: cx, z: cz, kind: 'chime', mesh: chime, pulse: 0 });

  const embers = makeEmbers();
  scene.add(embers);

  return { props, brazierFlame: flame, brazierSmoke: smoke, embers };
}

function addCrossing(
  wood: THREE.BufferGeometry[],
  stone: THREE.BufferGeometry[],
  lamps: THREE.BufferGeometry[],
  bannerTime: { value: number },
  scene: THREE.Scene,
): void {
  const corners = [
    { x: 8.5, z: 7.2 },
    { x: -8.6, z: 7.4 },
    { x: 8.4, z: -8.2 },
    { x: -8.5, z: -7.6 },
  ];
  const clothMat = new THREE.MeshStandardMaterial({
    color: 0xc46a3a,
    roughness: 0.85,
    side: THREE.DoubleSide,
    vertexColors: false,
  });
  clothMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = bannerTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed.y += sin(uTime * 1.6 + position.x * 0.7 + position.z * 0.5) * 0.06;`,
      );
  };
  const cloth: THREE.BufferGeometry[] = [];
  for (const c of corners) {
    const y = yAt(c.x, c.z);
    for (const [dx, dz] of [[-1.3, -0.9], [1.3, -0.9], [-1.3, 0.9], [1.3, 0.9]] as const) {
      wood.push(put(cyl(0.06, 0.08, 2.5, 5), c.x + dx, y + 1.25, c.z + dz));
      block(0.2, c.x + dx, c.z + dz);
    }
    const awning = new THREE.BoxGeometry(3.1, 0.05, 2.2);
    cloth.push(put(awning, c.x, y + 2.45, c.z));
    const lamp = new THREE.SphereGeometry(0.12, 6, 5);
    lamps.push(put(lamp, c.x, y + 2.15, c.z));
  }
  const canopy = solid(cloth, clothMat);
  if (canopy) scene.add(canopy);

  const crates = [
    { x: 13.5, z: 6.5, s: [0.7, 0.55, 0.6] },
    { x: 14.4, z: 7.3, s: [0.5, 0.4, 0.48] },
    { x: 13.2, z: 7.6, s: [0.45, 0.7, 0.45] },
  ];
  for (const c of crates) {
    const box = new THREE.BoxGeometry(c.s[0], c.s[1], c.s[2]);
    wood.push(put(box, c.x, yAt(c.x, c.z, c.s[1] / 2), c.z, 0.4));
  }
  block(0.7, 13.8, 7);
  const barrel = cyl(0.32, 0.34, 0.7, 8);
  wood.push(put(barrel, -13.2, yAt(-13.2, 6.4, 0.35), 6.4));
  block(0.36, -13.2, 6.4);

  const cairns = [
    { x: 0, z: -24, rot: Math.PI },
    { x: 24, z: 0, rot: Math.PI / 2 },
    { x: 0, z: 24, rot: 0 },
    { x: -24, z: 0, rot: -Math.PI / 2 },
  ];
  for (const c of cairns) {
    const y = yAt(c.x, c.z);
    wood.push(put(new THREE.BoxGeometry(0.08, 0.7, 0.28), c.x, y + 0.7, c.z, c.rot));
    for (let i = 0; i < 3; i++) {
      const rock = new THREE.DodecahedronGeometry(0.28 - i * 0.06, 0);
      stone.push(put(rock, c.x + (i - 1) * 0.05, y + 0.18 + i * 0.22, c.z));
    }
    block(0.35, c.x, c.z);
  }
}

function addCamp(wood: THREE.BufferGeometry[], hide: THREE.BufferGeometry[], scene: THREE.Scene): void {
  const racks = [
    { x: -148, z: 28 },
    { x: -136, z: 12 },
  ];
  for (const r of racks) {
    const y = yAt(r.x, r.z);
    wood.push(put(cyl(0.05, 0.06, 1.7, 5), r.x - 1.1, y + 0.85, r.z));
    wood.push(put(cyl(0.05, 0.06, 1.7, 5), r.x + 1.1, y + 0.85, r.z));
    const bar = cyl(0.04, 0.04, 2.3, 5);
    bar.rotateZ(Math.PI / 2);
    wood.push(put(bar, r.x, y + 1.55, r.z));
    const skin = new THREE.BoxGeometry(0.55, 0.8, 0.04);
    hide.push(put(skin, r.x - 0.35, y + 0.95, r.z));
    hide.push(put(skin, r.x + 0.35, y + 0.85, r.z, 0.2));
  }
  const bannerZ = 24;
  const bannerX = -160;
  const y = yAt(bannerX, bannerZ);
  const pole = cyl(0.05, 0.06, 2.2, 5);
  wood.push(put(pole, bannerX, y + 1.1, bannerZ));
  const flag = new THREE.PlaneGeometry(1.1, 0.62, 1, 3);
  flag.translate(0.55, 0, 0);
  const flagMat = new THREE.MeshStandardMaterial({ color: 0x9a3a28, roughness: 0.8, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(flag, flagMat);
  mesh.position.set(bannerX, y + 1.85, bannerZ);
  scene.add(mesh);
}

function addOverlook(wood: THREE.BufferGeometry[], stone: THREE.BufferGeometry[]): void {
  const x = 74;
  const z = -142;
  const y = yAt(x, z);
  const posts = [
    [x - 1.6, z - 1.4],
    [x + 1.6, z - 1.4],
    [x - 1.6, z + 1.4],
    [x + 1.6, z + 1.4],
  ];
  for (const [px, pz] of posts) {
    wood.push(put(cyl(0.1, 0.14, 4.2, 6), px, y + 2.1, pz));
    block(0.28, px, pz);
  }
  for (const edge of [
    [x, z - 1.4, 3.4, 0],
    [x, z + 1.4, 3.4, 0],
    [x - 1.6, z, 2.8, Math.PI / 2],
    [x + 1.6, z, 2.8, Math.PI / 2],
  ] as const) {
    const rail = new THREE.BoxGeometry(edge[2], 0.08, 0.08);
    wood.push(put(rail, edge[0], y + 1.15, edge[1], edge[3]));
    const cap = new THREE.BoxGeometry(edge[2], 0.08, 0.08);
    wood.push(put(cap, edge[0], y + 3.7, edge[1], edge[3]));
  }
  const ladder = new THREE.BoxGeometry(0.08, 2.4, 0.5);
  wood.push(put(ladder, x + 1.6, y + 1.3, z));
  const bowl = new THREE.CylinderGeometry(0.55, 0.42, 0.28, 8);
  stone.push(put(bowl, 86, yAt(86, -146, 0.45), -146));
}

function addRuins(stone: THREE.BufferGeometry[]): void {
  const x = RUINS.x;
  const z = RUINS.z;
  const y = yAt(x, z);
  stone.push(put(cyl(0.42, 0.5, 3.1, 7), x - 1.8, y + 1.55, z));
  stone.push(put(cyl(0.42, 0.5, 3.1, 7), x + 1.8, y + 1.55, z));
  const arch = new THREE.TorusGeometry(1.9, 0.28, 6, 10, Math.PI);
  arch.rotateZ(Math.PI / 2);
  stone.push(put(arch, x, y + 2.7, z));
  block(0.55, x - 1.8, z);
  block(0.55, x + 1.8, z);
  const pillars = [
    { x: x + 4.5, z: z + 2.2, h: 2.4 },
    { x: x - 4.2, z: z + 3.1, h: 1.3 },
    { x: x + 2.4, z: z - 3.4, h: 1.8 },
  ];
  for (const p of pillars) {
    const py = yAt(p.x, p.z);
    stone.push(put(cyl(0.28, 0.36, p.h, 6), p.x, py + p.h / 2, p.z, 0.2));
    const broken = new THREE.BoxGeometry(0.7, 0.22, 0.45);
    stone.push(put(broken, p.x + 0.4, py + 0.12, p.z + 0.3, 0.6));
    block(0.4, p.x, p.z);
  }
  const dial = cyl(1.15, 1.2, 0.18, 10);
  stone.push(put(dial, x + 0.4, yAt(x, z + 4, 0.1), z + 4.2));
  const gnomon = new THREE.BoxGeometry(0.08, 0.7, 0.08);
  stone.push(put(gnomon, x + 0.4, yAt(x, z + 4, 0.45), z + 4.2, 0.5));
  const frame = cyl(0.06, 0.07, 2.2, 5);
  stone.push(put(frame, x + 3.2, yAt(x + 3.2, z - 1.4, 1.1), z - 1.4));
}

function addBoneFlats(bone: THREE.BufferGeometry[]): void {
  const x = BONE_FLATS.x;
  const z = BONE_FLATS.z;
  const y = yAt(x, z);
  for (let i = 0; i < 7; i++) {
    const along = (i % 7) - 3;
    const rib = new THREE.TorusGeometry(3.1, 0.11, 4, 8, Math.PI * 0.85);
    rib.rotateZ(Math.PI / 2 + (i - 3) * 0.04);
    bone.push(put(rib, x, y, z + along * 0.85));
  }
  block(0.4, x - 2.6, z);
  block(0.4, x + 2.6, z);
  const skull = new THREE.SphereGeometry(1.35, 8, 6);
  skull.scale(1.15, 0.9, 1.4);
  bone.push(put(skull, x + 7.5, yAt(x + 7.5, z + 4, 0.9), z + 4));
  const jaw = new THREE.BoxGeometry(1.1, 0.28, 0.7);
  bone.push(put(jaw, x + 8.3, yAt(x + 8.3, z + 4.6, 0.2), z + 4.6, 0.4));
  block(1.1, x + 7.5, z + 4);
  for (let i = 0; i < 6; i++) {
    const fx = x - 6 + (i % 3) * 2.2;
    const fz = z + 5 + Math.floor(i / 3) * 2;
    const fossil = new THREE.BoxGeometry(0.7, 0.08, 0.16);
    bone.push(put(fossil, fx, yAt(fx, fz, 0.05), fz, i));
  }
}

function addOasis(wood: THREE.BufferGeometry[], stone: THREE.BufferGeometry[], scene: THREE.Scene): void {
  const z = OASIS_BRIDGE.z;
  const span = OASIS_BRIDGE.x1 - OASIS_BRIDGE.x0;
  const mid = (OASIS_BRIDGE.x0 + OASIS_BRIDGE.x1) / 2;
  const deckY = terrainHeight(mid, z) - 0.02;
  const deck = new THREE.BoxGeometry(span, 0.12, OASIS_BRIDGE.halfWidth * 2);
  wood.push(put(deck, mid, deckY, z));
  for (const side of [-1, 1]) {
    const rail = new THREE.BoxGeometry(span, 0.08, 0.08);
    wood.push(put(rail, mid, deckY + 0.7, z + side * (OASIS_BRIDGE.halfWidth - 0.1)));
    for (let i = 0; i <= 4; i++) {
      const x = OASIS_BRIDGE.x0 + (span * i) / 4;
      wood.push(put(cyl(0.05, 0.06, 0.8, 5), x, deckY + 0.35, z + side * (OASIS_BRIDGE.halfWidth - 0.1)));
    }
  }
  const reedGeo = new THREE.ConeGeometry(0.08, 1.15, 4);
  reedGeo.translate(0, 0.55, 0);
  tint(reedGeo, new THREE.Color(0x7d8a42));
  const reeds = new THREE.InstancedMesh(reedGeo, REED, 22);
  reeds.castShadow = false;
  const dummy = new THREE.Object3D();
  for (let i = 0; i < 22; i++) {
    const a = (i / 22) * Math.PI * 2;
    const rad = 12 + (i % 3) * 1.4;
    const x = 24 + Math.cos(a) * rad;
    const rz = 162 + Math.sin(a) * rad * 0.72;
    dummy.position.set(x, terrainHeight(x, rz), rz);
    dummy.rotation.set(0, i, 0);
    dummy.scale.setScalar(0.8 + (i % 5) * 0.1);
    dummy.updateMatrix();
    reeds.setMatrixAt(i, dummy.matrix);
  }
  reeds.instanceMatrix.needsUpdate = true;
  scene.add(reeds);

  const trunk = cyl(0.12, 0.18, 3.2, 5);
  trunk.translate(0, 1.6, 0);
  const frond = new THREE.ConeGeometry(0.9, 0.35, 5);
  frond.translate(0, 3.3, 0);
  const palm = mergeGeometries([trunk, frond], false)!;
  tint(palm, new THREE.Color(0x6a7034));
  const palms = new THREE.InstancedMesh(palm, REED, 4);
  palms.castShadow = true;
  const spots = [
    { x: 10, z: 150 },
    { x: 36, z: 154 },
    { x: 8, z: 172 },
    { x: 38, z: 170 },
  ];
  spots.forEach((s, i) => {
    dummy.position.set(s.x, terrainHeight(s.x, s.z), s.z);
    dummy.rotation.set(0, i, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    palms.setMatrixAt(i, dummy.matrix);
    block(0.3, s.x, s.z);
  });
  palms.instanceMatrix.needsUpdate = true;
  scene.add(palms);

  for (const s of [
    { x: 2, z: 127 },
    { x: 7, z: 130 },
    { x: 12, z: 127 },
    { x: 17, z: 130 },
  ]) {
    const rock = new THREE.SphereGeometry(0.55, 6, 4);
    rock.scale(1, 0.35, 1);
    stone.push(put(rock, s.x, yAt(s.x, s.z, 0.08), s.z));
  }
}

function makeSmoke(x: number, y: number, z: number): THREE.Points {
  const count = 28;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = x + (Math.random() - 0.5) * 0.4;
    positions[i * 3 + 1] = y + Math.random() * 3.5;
    positions[i * 3 + 2] = z + (Math.random() - 0.5) * 0.4;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({
    color: 0xc8b8a4,
    size: 0.35,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
  });
  return new THREE.Points(geo, mat);
}

function makeEmbers(): THREE.Points {
  const count = 40;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = -146 + (Math.random() - 0.5) * 1.2;
    positions[i * 3 + 1] = terrainHeight(-146, 16) + 0.4 + Math.random() * 1.6;
    positions[i * 3 + 2] = 16 + (Math.random() - 0.5) * 1.2;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({
    color: 0xffa040,
    size: 0.08,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  return new THREE.Points(geo, mat);
}
