import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  CAMP,
  HOLE,
  MESAS,
  SPAWN,
  SUN_CHEST,
  colliders,
  baseTerrain,
  getDressing,
  holeWaterY,
  insideMesa,
  mesaProximity,
  overlookCapY,
  riverBed,
  roadMask,
  terrainHeight,
} from './terrain';
import { buildLandmarks } from './landmarks';
import { OVERLOOK_PLATEAU } from './zones';

export interface ChestState {
  id: string;
  name: string;
  x: number;
  z: number;
  open: boolean;
  base: THREE.Object3D;
  lid: THREE.Object3D;
}

export interface PropState {
  id: string;
  name: string;
  x: number;
  z: number;
  kind: 'banner' | 'drum' | 'sack' | 'pot' | 'brazier' | 'chime';
  mesh: THREE.Object3D;
  pulse: number;
  lit?: boolean;
}

export interface WorldHandles {
  sunDapple: number;
  grassTime: { value: number };
  bannerTime: { value: number };
  bannerBoost: { value: number };
  fire: THREE.Object3D;
  fireLight: THREE.PointLight;
  chests: ChestState[];
  props: PropState[];
  creatures: { birds: THREE.InstancedMesh; beasts: THREE.InstancedMesh };
  dust: THREE.Points;
  update(time: number, dt: number, focus: THREE.Vector3): void;
}

const WOOD = new THREE.MeshStandardMaterial({ color: 0x6b4428, roughness: 0.9, metalness: 0 });
const HIDE = new THREE.MeshStandardMaterial({ color: 0x8a5a32, roughness: 0.92, metalness: 0 });
const ROCK = new THREE.MeshStandardMaterial({ color: 0xa07858, roughness: 0.96, metalness: 0, vertexColors: true });
const BONE_MAT = new THREE.MeshStandardMaterial({ color: 0xd9c7a2, roughness: 0.8, metalness: 0 });
const DARK_WOOD = new THREE.MeshStandardMaterial({ color: 0x4e301c, roughness: 0.88, metalness: 0 });

function standard(color: number, roughness = 0.9): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness: 0 });
}

function paint(geo: THREE.BufferGeometry, color: THREE.Color): void {
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const n = 0.85 + ((i * 17) % 10) * 0.015;
    colors[i * 3] = color.r * n;
    colors[i * 3 + 1] = color.g * n;
    colors[i * 3 + 2] = color.b * n;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

export function buildWorld(scene: THREE.Scene, sun: THREE.DirectionalLight): WorldHandles {
  colliders.length = 0;
  for (const m of MESAS) {
    const hole = m === MESAS[1] ? OVERLOOK_PLATEAU : null;
    if (!hole) {
      colliders.push({ kind: 'box', minX: m.minX, maxX: m.maxX, minZ: m.minZ, maxZ: m.maxZ });
      continue;
    }
    colliders.push({ kind: 'box', minX: m.minX, maxX: hole.minX, minZ: m.minZ, maxZ: m.maxZ });
    colliders.push({ kind: 'box', minX: hole.maxX, maxX: m.maxX, minZ: m.minZ, maxZ: m.maxZ });
    colliders.push({ kind: 'box', minX: hole.minX, maxX: hole.maxX, minZ: m.minZ, maxZ: hole.minZ });
  }
  colliders.push({ kind: 'cyl', x: 0, z: -2, r: 0.95 });

  const sky = makeSky();
  const clouds = makeClouds();
  const shafts = makeShafts();
  scene.add(sky);
  scene.add(clouds);
  scene.add(shafts);
  scene.add(makeTerrain());
  scene.add(makeMesas());
  scene.add(makeRiverRibbon());
  scene.add(makeWater());
  scene.add(makeTrees());
  scene.add(makeRocks());
  scene.add(makeBones());
  scene.add(makeMounds());
  scene.add(makeHuts());
  scene.add(makeRacks());
  scene.add(makeSigns());
  scene.add(makeWell());
  scene.add(makeRing());
  scene.add(makeCart());

  const grassTime = { value: 0 };
  scene.add(makeGrass(grassTime));

  const chests = makeChests(scene);
  const props = makeProps(scene);
  const landmarks = buildLandmarks(scene, props.bannerTime);
  props.list.push(...landmarks.props);
  const fire = makeFire();
  scene.add(fire.group);
  const fireLight = new THREE.PointLight(0xff7a3a, 6, 16, 2);
  fireLight.position.set(CAMP.x, terrainHeight(CAMP.x, CAMP.z) + 1.3, CAMP.z);
  fireLight.castShadow = false;
  scene.add(fireLight);

  const dust = makeDust();
  scene.add(dust);

  const creatures = makeCreatures();
  scene.add(creatures.birds);
  scene.add(creatures.beasts);

  sun.target.position.set(0, 0, 0);
  scene.add(sun.target);
  const sunDir = new THREE.Vector3(-58, 16, 12).normalize();
  const lightDir = sunDir.clone().multiplyScalar(-1);
  const shaftQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), lightDir);

  return {
    sunDapple: 1,
    grassTime,
    bannerTime: props.bannerTime,
    bannerBoost: props.bannerBoost,
    fire: fire.group,
    fireLight,
    chests,
    props: props.list,
    creatures: { birds: creatures.birds, beasts: creatures.beasts },
    dust,
    update(time, dt, focus) {
      grassTime.value = time;
      props.bannerTime.value = time;
      const cover = cloudCover(time);
      this.sunDapple = 1 - cover * 0.62;
      sun.intensity = 2.55 + 1.7 * this.sunDapple;
      sunDir.set(-58, 16, 12).normalize();
      lightDir.copy(sunDir).multiplyScalar(-1);
      shaftQuat.setFromUnitVectors(new THREE.Vector3(0, -1, 0), lightDir);
      sky.position.set(focus.x, 0, focus.z);
      const skyMat = sky.material as THREE.ShaderMaterial;
      skyMat.uniforms.uSun.value.copy(sunDir);
      skyMat.uniforms.uCam.value.set(focus.x, focus.y + 1.6, focus.z);
      const cloudMat = clouds.material as THREE.ShaderMaterial;
      cloudMat.uniforms.uTime.value = time;
      cloudMat.uniforms.uSun.value.copy(sunDir);
      cloudMat.uniforms.uCam.value.set(focus.x, focus.y, focus.z);
      const shaftMat = shafts.material as THREE.ShaderMaterial;
      shaftMat.uniforms.uTime.value = time;
      shaftMat.uniforms.uCover.value = cover;
      shafts.quaternion.copy(shaftQuat);
      shafts.position.set(focus.x, focus.y + 8, focus.z).addScaledVector(lightDir, -28);
      fire.group.scale.setScalar(1 + Math.sin(time * 14) * 0.08 + Math.sin(time * 23) * 0.04);
      fireLight.intensity = (6.4 + Math.sin(time * 11) * 1.5 + Math.sin(time * 27) * 0.8 + Math.sin(time * 6.5) * 0.45) * (0.85 + 0.15 * this.sunDapple);
      waterTime.value = time;
      for (const chest of chests) {
        const target = chest.open ? -1.35 : 0;
        chest.lid.rotation.x = THREE.MathUtils.damp(chest.lid.rotation.x, target, 7, dt);
      }
      for (const prop of props.list) {
        if (prop.kind === 'drum') {
          prop.pulse = Math.max(0, prop.pulse - dt * 2.2);
          const s = 1 + prop.pulse * 0.18;
          prop.mesh.scale.set(s, 1 + prop.pulse * 0.08, s);
        } else if (prop.kind === 'sack' || prop.kind === 'pot') {
          prop.pulse = Math.max(0, prop.pulse - dt);
          prop.mesh.rotation.z = Math.sin(prop.pulse * 12) * prop.pulse * 0.4;
          if (prop.kind === 'pot') {
            const s = 1 + prop.pulse * 0.08;
            prop.mesh.scale.set(1.1 * s, 0.72 * s, 1.1 * s);
          }
        } else if (prop.kind === 'chime') {
          prop.pulse = Math.max(0, prop.pulse - dt * 0.6);
          prop.mesh.rotation.z = Math.sin(prop.pulse * 18) * prop.pulse * 0.35;
        } else if (prop.kind === 'brazier') {
          prop.pulse = Math.max(0, prop.pulse - dt * 0.8);
          landmarks.brazierFlame.visible = !!prop.lit;
          landmarks.brazierSmoke.visible = !!prop.lit;
          landmarks.brazierFlame.scale.setScalar(prop.lit ? 1 + Math.sin(time * 14) * 0.1 + prop.pulse * 0.6 : 1);
        } else {
          prop.pulse = Math.max(0, prop.pulse - dt * 0.35);
          props.bannerBoost.value = 0.15 + prop.pulse * 0.85;
        }
      }
      if (landmarks.brazierSmoke.visible) {
        const smoke = landmarks.brazierSmoke.geometry.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < smoke.count; i++) {
          let sy = smoke.getY(i) + dt * 0.8;
          if (sy > 4.2) sy = 1.1;
          smoke.setY(i, sy);
        }
        smoke.needsUpdate = true;
      }
      const embers = landmarks.embers.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < embers.count; i++) {
        let ey = embers.getY(i) + dt * (0.6 + (i % 4) * 0.15);
        if (ey > terrainHeight(-146, 16) + 2.4) ey = terrainHeight(-146, 16) + 0.35;
        embers.setY(i, ey);
      }
      embers.needsUpdate = true;
      const dustPos = dust.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < dustPos.count; i++) {
        let y = dustPos.getY(i) + dt * (0.15 + (i % 5) * 0.05);
        let x = dustPos.getX(i) + Math.sin(time * 0.4 + i) * dt * 0.25;
        let z = dustPos.getZ(i) + Math.cos(time * 0.3 + i * 0.7) * dt * 0.2;
        if (y > focus.y + 6) y = focus.y + (i % 7) * 0.2;
        if (x > focus.x + 18) x -= 36;
        if (x < focus.x - 18) x += 36;
        if (z > focus.z + 18) z -= 36;
        if (z < focus.z - 18) z += 36;
        dustPos.setXYZ(i, x, y, z);
      }
      dustPos.needsUpdate = true;
      creatures.update(time);
    },
  };
}

function cloudCover(time: number): number {
  const a = Math.sin(time * 0.07) * 0.5 + 0.5;
  const b = Math.sin(time * 0.13 + 1.7) * 0.5 + 0.5;
  const c = Math.sin(time * 0.05 + 0.4) * 0.5 + 0.5;
  return Math.pow(a * 0.65 + b * 0.35, 1.15) * (0.35 + 0.65 * c);
}

function makeSky(): THREE.Mesh {
  const geo = new THREE.SphereGeometry(420, 28, 18);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTop: { value: new THREE.Color(0xf6d7a0) },
      uMid: { value: new THREE.Color(0xf0c070) },
      uHor: { value: new THREE.Color(0xe0b56a) },
      uSun: { value: new THREE.Vector3(-0.85, 0.35, 0.25).normalize() },
      uCam: { value: new THREE.Vector3() },
    },
    vertexShader: `
      varying vec3 vWorld;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: `
      varying vec3 vWorld;
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uHor;
      uniform vec3 uSun;
      uniform vec3 uCam;
      void main() {
        vec3 dir = normalize(vWorld - uCam);
        float h = dir.y;
        vec3 col = mix(uHor, uMid, smoothstep(-0.08, 0.22, h));
        col = mix(col, uTop, smoothstep(0.18, 0.82, h));
        float sunDot = max(dot(dir, normalize(uSun)), 0.0);
        float mie = pow(sunDot, 6.0);
        float core = pow(sunDot, 64.0);
        col += vec3(1.0, 0.62, 0.28) * mie * 0.72;
        col += vec3(1.0, 0.93, 0.72) * core;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  mesh.renderOrder = -2;
  return mesh;
}

function makeClouds(): THREE.Mesh {
  const positions: number[] = [];
  const uvs: number[] = [];
  const phases: number[] = [];
  const quads = 12;
  const pushQuad = (
    cx: number, cy: number, cz: number,
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    phase: number,
  ) => {
    const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (const [u, v] of corners) {
      positions.push(cx + ax * u + bx * v, cy + ay * u + by * v, cz + az * u + bz * v);
      uvs.push(u * 0.5 + 0.5, v * 0.5 + 0.5);
      phases.push(phase);
    }
  };
  for (let i = 0; i < quads; i++) {
    const angle = -2.6 + (i % 6) * 0.42;
    const radius = 80 + (i % 3) * 30;
    const cx = Math.cos(angle) * radius;
    const cz = Math.sin(angle) * radius * 0.6;
    const cy = 22 + (i % 4) * 6;
    const w = 48 + (i % 3) * 16;
    const h = 16 + (i % 3) * 5;
    const phase = i * 1.7;
    const yaw = angle + Math.PI / 2;
    const rx = Math.cos(yaw) * w;
    const rz = Math.sin(yaw) * w;
    pushQuad(cx, cy, cz, rx, 0, rz, 0, h, 0, phase);
    const yaw2 = yaw + 0.9;
    pushQuad(cx, cy, cz, Math.cos(yaw2) * w * 0.85, 0, Math.sin(yaw2) * w * 0.85, 0, h * 0.9, 0, phase + 0.4);
  }
  const indices: number[] = [];
  for (let i = 0; i < quads * 2; i++) {
    const b = i * 4;
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1));
  geo.setIndex(indices);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uSun: { value: new THREE.Vector3(-0.85, 0.35, 0.25).normalize() },
      uCam: { value: new THREE.Vector3() },
    },
    vertexShader: `
      attribute float aPhase;
      uniform float uTime;
      uniform vec3 uCam;
      varying vec2 vUv;
      varying float vShade;
      varying vec3 vWorld;
      void main() {
        vUv = uv;
        vec3 p = position;
        float drift = uTime * 2.4 + aPhase * 18.0;
        p.x += drift;
        p.z += drift * 0.35;
        float span = 460.0;
        p.x = mod(p.x - uCam.x + span * 0.5, span) - span * 0.5;
        p.z = mod(p.z - uCam.z + span * 0.5, span) - span * 0.5;
        vec4 world = modelMatrix * vec4(p, 1.0);
        world.x += uCam.x;
        world.z += uCam.z;
        vWorld = world.xyz;
        vShade = 0.45 + 0.55 * fract(aPhase * 0.37);
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      varying float vShade;
      varying vec3 vWorld;
      uniform vec3 uSun;
      uniform vec3 uCam;
      void main() {
        vec2 q = vUv * 2.0 - 1.0;
        float body = 1.0 - smoothstep(0.55, 1.05, length(q * vec2(1.0, 1.7)));
        float puff = 1.0 - smoothstep(0.2, 0.85, length((q - vec2(0.22, 0.05)) * vec2(1.5, 2.1)));
        float puff2 = 1.0 - smoothstep(0.15, 0.7, length((q + vec2(0.28, 0.02)) * vec2(1.8, 2.4)));
        float alpha = clamp(body + puff * 0.8 + puff2 * 0.55, 0.0, 1.0);
        if (alpha < 0.03) discard;
        vec3 dir = normalize(uSun);
        float rim = pow(max(dot(normalize(vWorld - uCam), dir), 0.0), 1.4);
        vec3 shadowCol = vec3(0.48, 0.34, 0.26);
        vec3 silver = vec3(0.93, 0.88, 0.8);
        vec3 amber = vec3(1.0, 0.7, 0.32);
        vec3 col = mix(shadowCol, mix(silver, amber, rim), 0.25 + 0.75 * rim);
        col *= 0.9 + 0.15 * vShade;
        gl_FragColor = vec4(col, alpha * 0.94);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = -1;
  return mesh;
}

function makeShafts(): THREE.Mesh {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const beams = [
    { x: 0, z: 0, len: 110, r0: 1.6, r1: 16 },
    { x: 9, z: -4, len: 100, r0: 1.1, r1: 12 },
    { x: -11, z: 5, len: 104, r0: 1.2, r1: 13 },
    { x: 4, z: 10, len: 90, r0: 0.8, r1: 9 },
    { x: -5, z: -9, len: 96, r0: 0.9, r1: 10 },
  ];
  const segments = 8;
  const rings = 6;
  for (const beam of beams) {
    const base = positions.length / 3;
    const stride = segments + 1;
    for (let i = 0; i <= rings; i++) {
      const t = i / rings;
      const y = -t * beam.len;
      const r = beam.r0 + (beam.r1 - beam.r0) * t;
      positions.push(beam.x, y, beam.z);
      uvs.push(0, t);
      for (let s = 0; s < segments; s++) {
        const a = (s / segments) * Math.PI * 2;
        positions.push(beam.x + Math.cos(a) * r, y, beam.z + Math.sin(a) * r);
        uvs.push(1, t);
      }
    }
    for (let i = 0; i < rings; i++) {
      for (let s = 0; s < segments; s++) {
        const c0 = base + i * stride;
        const c1 = base + (i + 1) * stride;
        const e0 = c0 + 1 + s;
        const e1 = c0 + 1 + ((s + 1) % segments);
        const f0 = c1 + 1 + s;
        const f1 = c1 + 1 + ((s + 1) % segments);
        indices.push(c0, e0, e1);
        indices.push(c1, f1, f0);
        indices.push(e0, f0, e1, e1, f0, f1);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    toneMapped: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uCover: { value: 0.2 },
      uColor: { value: new THREE.Color(0xffc27a) },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorld;
      void main() {
        vUv = uv;
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      varying vec3 vWorld;
      uniform float uTime;
      uniform float uCover;
      uniform vec3 uColor;
      void main() {
        float radial = 1.0 - smoothstep(0.12, 1.0, vUv.x);
        float fres = pow(radial, 1.35);
        float along = smoothstep(0.0, 0.18, vUv.y) * smoothstep(1.0, 0.62, vUv.y);
        float shimmer = 0.82 + 0.18 * sin(uTime * 1.7 + vWorld.x * 0.15 + vWorld.y * 0.35 + vWorld.z * 0.12);
        float dust = 0.9 + 0.1 * sin(uTime * 3.1 + vUv.y * 18.0 + vWorld.x * 0.4);
        float occ = mix(1.0, 0.22, clamp(uCover, 0.0, 1.0));
        float alpha = fres * along * shimmer * dust * occ;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(uColor * (0.9 + 0.45 * fres), alpha * 0.72);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 2;
  return mesh;
}

function terrainTint(x: number, z: number): THREE.Color {
  const road = roadMask(x, z);
  const bed = riverBed(x, z);
  const mesa = mesaProximity(x, z);
  const hole = Math.hypot(x - HOLE.x, z - HOLE.z);
  const wet = hole < HOLE.radius ? 1 - hole / HOLE.radius : 0;
  const n = ((Math.sin(x * 0.17) + Math.cos(z * 0.13)) * 0.5 + 1) * 0.5;
  const grass = new THREE.Color(0xd4b56a).lerp(new THREE.Color(0x8a7a3a), n);
  const packed = new THREE.Color(0x8a6a48);
  const crack = new THREE.Color(0xa07848).lerp(new THREE.Color(0x6a5038), n);
  const rock = new THREE.Color(0xb08a62);
  const mud = new THREE.Color(0x5c4636);
  const col = grass.clone();
  col.lerp(packed, road);
  col.lerp(crack, bed * 0.85);
  col.lerp(rock, mesa * 0.75);
  col.lerp(mud, wet * 0.55);
  return col;
}

function makeTerrain(): THREE.Mesh {
  const seg = 120;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  for (let iz = 0; iz <= seg; iz++) {
    for (let ix = 0; ix <= seg; ix++) {
      const x = -200 + (ix / seg) * 400;
      const z = -200 + (iz / seg) * 400;
      const y = terrainHeight(x, z);
      positions.push(x, y, z);
      const c = terrainTint(x, z);
      colors.push(c.r, c.g, c.b);
    }
  }
  for (let iz = 0; iz < seg; iz++) {
    for (let ix = 0; ix < seg; ix++) {
      const a = iz * (seg + 1) + ix;
      const b = a + 1;
      const c = a + (seg + 1);
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  return mesh;
}

function makeMesas(): THREE.Mesh {
  const geos: THREE.BufferGeometry[] = [];
  const rock = new THREE.Color(0xc4845a);
  for (const m of MESAS) {
    const samples: number[] = [];
    for (let i = 0; i < 6; i++) {
      const x = m.minX + ((i % 3) / 2) * (m.maxX - m.minX);
      const z = m.minZ + (Math.floor(i / 3) / 1) * (m.maxZ - m.minZ);
      samples.push(baseTerrain(x, z));
    }
    const base = Math.min(...samples) - 1.2;
    const top = base + m.h;
    const w = m.maxX - m.minX;
    const d = m.maxZ - m.minZ;
    const geo = new THREE.BoxGeometry(w, top - base, d, 4, 1, 4);
    const pos = geo.getAttribute('position');
    const colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y > (top - base) * 0.35) {
        pos.setY(i, y + Math.sin(pos.getX(i) * 0.35) * 0.8 + Math.cos(pos.getZ(i) * 0.28) * 0.6);
      }
      const shade = 0.75 + ((i * 13) % 8) * 0.04;
      const high = y > (top - base) * 0.3 ? 1.08 : 0.82;
      colors[i * 3] = rock.r * shade * high;
      colors[i * 3 + 1] = rock.g * shade * (high * 0.85);
      colors[i * 3 + 2] = rock.b * shade * 0.75;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.translate((m.minX + m.maxX) / 2, (base + top) / 2, (m.minZ + m.maxZ) / 2);
    if (m === MESAS[1]) {
      const cap = overlookCapY();
      const pos = geo.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const z = pos.getZ(i);
        if (
          x >= OVERLOOK_PLATEAU.minX && x <= OVERLOOK_PLATEAU.maxX
          && z >= OVERLOOK_PLATEAU.minZ && z <= OVERLOOK_PLATEAU.maxZ
          && pos.getY(i) > cap - 4
        ) pos.setY(i, cap + 0.02);
      }
    }
    geos.push(geo);
  }
  const merged = mergeGeometries(geos, false)!;
  merged.computeVertexNormals();
  const mesh = new THREE.Mesh(merged, ROCK);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function makeRiverRibbon(): THREE.Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const half = 7;
  for (let i = 0; i <= 36; i++) {
    const z = 64 + i * 3.6;
    const x = Math.sin(z * 0.02) * 20 + 6;
    const y = baseTerrain(x, z) + 0.06;
    positions.push(x - half, y, z, x + half, y, z);
    if (i > 0) {
      const a = (i - 1) * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    color: 0x6a3428,
    roughness: 1,
    metalness: 0,
    transparent: true,
    opacity: 0.4,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  return mesh;
}

const waterTime = { value: 0 };

function makeWater(): THREE.Mesh {
  const geo = new THREE.CircleGeometry(HOLE.radius * 0.72, 28);
  geo.rotateX(-Math.PI / 2);
  const y = holeWaterY();
  const mat = new THREE.MeshStandardMaterial({
    color: 0x6e8c78,
    roughness: 0.16,
    metalness: 0.08,
    transparent: true,
    opacity: 0.82,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = waterTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed.y += sin(uTime * 1.7 + position.x * 0.55 + position.z * 0.42) * 0.045
          + sin(uTime * 2.6 + position.x * 1.3) * 0.02;`,
      );
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(HOLE.x, y, HOLE.z);
  mesh.receiveShadow = true;
  return mesh;
}

function makeTreeGeometry(): THREE.BufferGeometry {
  const trunk = new THREE.CylinderGeometry(0.11, 0.18, 2.5, 6);
  trunk.translate(0, 1.25, 0);
  const pos = trunk.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) > 1.6) {
      pos.setX(i, pos.getX(i) + 0.18);
      pos.setZ(i, pos.getZ(i) - 0.08);
    }
  }
  const canopy = new THREE.CylinderGeometry(1.55, 1.75, 0.32, 8);
  canopy.translate(0.15, 2.55, -0.05);
  const cap2 = new THREE.CylinderGeometry(1.05, 1.2, 0.22, 7);
  cap2.translate(-0.35, 2.72, 0.25);
  const merged = mergeGeometries([trunk, canopy, cap2], false)!;
  paint(merged, new THREE.Color(0x6a7030));
  // Trunk vertices are lower; recolor them browner.
  const p = merged.getAttribute('position');
  const c = merged.getAttribute('color');
  for (let i = 0; i < p.count; i++) {
    if (p.getY(i) < 2.15) {
      c.setXYZ(i, 0.32, 0.2, 0.1);
    }
  }
  merged.computeVertexNormals();
  return merged;
}

function makeTrees(): THREE.InstancedMesh {
  const geo = makeTreeGeometry();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  const trees = getDressing().trees;
  const mesh = new THREE.InstancedMesh(geo, mat, trees.length);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const dummy = new THREE.Object3D();
  trees.forEach((t, i) => {
    dummy.position.set(t.x, terrainHeight(t.x, t.z), t.z);
    dummy.rotation.set(0, t.rot, 0);
    dummy.scale.setScalar(t.scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    colliders.push({ kind: 'cyl', x: t.x, z: t.z, r: 0.42 * t.scale });
  });
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

function makeRocks(): THREE.InstancedMesh {
  const geo = new THREE.IcosahedronGeometry(0.7, 0);
  geo.scale(1.3, 0.72, 1.05);
  const mat = standard(0x7d4a3c, 0.95);
  const rocks = getDressing().rocks;
  const mesh = new THREE.InstancedMesh(geo, mat, rocks.length);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const dummy = new THREE.Object3D();
  rocks.forEach((r, i) => {
    dummy.position.set(r.x, terrainHeight(r.x, r.z) + 0.15 * r.scale, r.z);
    dummy.rotation.set(r.variant, r.rot, r.variant * 0.4);
    dummy.scale.set(r.scale, r.scale * (0.6 + r.variant * 0.4), r.scale * 0.9);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    if (r.scale > 0.7) colliders.push({ kind: 'cyl', x: r.x, z: r.z, r: 0.55 * r.scale });
  });
  return mesh;
}

function makeBones(): THREE.InstancedMesh {
  const a = new THREE.BoxGeometry(0.55, 0.08, 0.08);
  const b = new THREE.BoxGeometry(0.12, 0.08, 0.22);
  b.translate(0.2, 0, 0);
  const geo = mergeGeometries([a, b], false)!;
  const bones = getDressing().bones;
  const mesh = new THREE.InstancedMesh(geo, BONE_MAT, bones.length);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  const dummy = new THREE.Object3D();
  bones.forEach((bn, i) => {
    dummy.position.set(bn.x, terrainHeight(bn.x, bn.z) + 0.05, bn.z);
    dummy.rotation.set(0, bn.rot, 0);
    dummy.scale.setScalar(bn.scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  });
  return mesh;
}

function makeMounds(): THREE.InstancedMesh {
  const geo = new THREE.ConeGeometry(0.7, 1.5, 6);
  geo.translate(0, 0.75, 0);
  const mat = standard(0x8d5a38, 0.95);
  const mounds = getDressing().mounds;
  const mesh = new THREE.InstancedMesh(geo, mat, mounds.length);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  const dummy = new THREE.Object3D();
  mounds.forEach((m, i) => {
    dummy.position.set(m.x, terrainHeight(m.x, m.z), m.z);
    dummy.rotation.set(0, m.rot, 0);
    dummy.scale.set(m.scale, 0.8 + m.variant * 0.6, m.scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    colliders.push({ kind: 'cyl', x: m.x, z: m.z, r: 0.55 * m.scale });
  });
  return mesh;
}

function makeHuts(): THREE.InstancedMesh {
  const wall = new THREE.CylinderGeometry(1.55, 1.75, 1.55, 8);
  wall.translate(0, 0.78, 0);
  const roof = new THREE.ConeGeometry(2.25, 1.25, 8);
  roof.translate(0, 2.05, 0);
  const geo = mergeGeometries([wall, roof], false)!;
  const p = geo.getAttribute('position');
  const colors = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const roofish = p.getY(i) > 1.55;
    const col = roofish ? new THREE.Color(0x7a3424) : new THREE.Color(0xc4a06a);
    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 });
  const spots = [
    { x: -158, z: 8, rot: 0.4, scale: 1.05 },
    { x: -162, z: 30, rot: 1.1, scale: 0.92 },
    { x: -130, z: 4, rot: -0.5, scale: 1.12 },
    { x: -172, z: 18, rot: 0.8, scale: 0.88 },
    { x: -138, z: 34, rot: -0.2, scale: 0.96 },
  ];
  const mesh = new THREE.InstancedMesh(geo, mat, spots.length);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const dummy = new THREE.Object3D();
  for (let i = 0; i < spots.length; i++) {
    const s = spots[i];
    dummy.position.set(s.x, terrainHeight(s.x, s.z), s.z);
    dummy.rotation.set(0, s.rot, 0);
    dummy.scale.setScalar(s.scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    colliders.push({
      kind: 'box',
      minX: s.x - 1.7 * s.scale,
      maxX: s.x + 1.7 * s.scale,
      minZ: s.z - 1.7 * s.scale,
      maxZ: s.z + 1.7 * s.scale,
    });
  }
  return mesh;
}

function makeRacks(): THREE.Mesh {
  const geos: THREE.BufferGeometry[] = [];
  const origin = { x: -150, z: 5 };
  const addPole = (x: number, z: number, h: number) => {
    const g = new THREE.CylinderGeometry(0.05, 0.06, h, 5);
    g.translate(origin.x + x, terrainHeight(origin.x, origin.z) + h / 2, origin.z + z);
    geos.push(g);
  };
  addPole(-1.2, 0, 1.6);
  addPole(1.2, 0, 1.6);
  const bar = new THREE.CylinderGeometry(0.04, 0.04, 2.5, 5);
  bar.rotateZ(Math.PI / 2);
  bar.translate(origin.x, terrainHeight(origin.x, origin.z) + 1.45, origin.z);
  geos.push(bar);
  const hide = new THREE.BoxGeometry(0.7, 0.9, 0.05);
  hide.translate(origin.x - 0.3, terrainHeight(origin.x, origin.z) + 0.9, origin.z);
  geos.push(hide);
  const merged = mergeGeometries(geos, false)!;
  const mesh = new THREE.Mesh(merged, WOOD);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function makeSignTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const labels = ['Redmesa Watch', 'Dustspire', 'Salt Cistern', 'Thorn Hollow'];
  labels.forEach((label, i) => {
    const x = i * 256;
    ctx.fillStyle = '#d7b07a';
    ctx.fillRect(x, 0, 256, 256);
    ctx.strokeStyle = '#6a3a22';
    ctx.lineWidth = 10;
    ctx.strokeRect(x + 8, 8, 240, 240);
    ctx.fillStyle = '#2a140e';
    ctx.font = '700 54px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const words = label.split(' ');
    if (words.length === 1) ctx.fillText(words[0], x + 128, 128);
    else {
      ctx.fillText(words[0], x + 128, 100);
      ctx.fillText(words.slice(1).join(' '), x + 128, 156);
    }
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeSigns(): THREE.Group {
  const group = new THREE.Group();
  const posts: THREE.BufferGeometry[] = [];
  const boards: THREE.BufferGeometry[] = [];
  const spots = [
    { x: 0, z: -11, rot: 0, uv: 0 },
    { x: 12, z: 0, rot: -Math.PI / 2, uv: 1 },
    { x: 0, z: 12, rot: Math.PI, uv: 2 },
    { x: -12, z: 0, rot: Math.PI / 2, uv: 3 },
  ];
  for (const s of spots) {
    const y = terrainHeight(s.x, s.z);
    const post = new THREE.CylinderGeometry(0.08, 0.1, 1.7, 6);
    post.translate(s.x, y + 0.85, s.z);
    posts.push(post);
    const board = new THREE.PlaneGeometry(1.7, 0.62);
    const uv = board.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, s.uv / 4 + uv.getX(i) * 0.25, 0.12 + uv.getY(i) * 0.76);
    }
    board.applyMatrix4(new THREE.Matrix4().makeRotationY(s.rot));
    board.translate(s.x, y + 1.45, s.z);
    // Nudge the board along its facing so it clears the post.
    boards.push(board);
    colliders.push({ kind: 'cyl', x: s.x, z: s.z, r: 0.28 });
  }
  const postMesh = new THREE.Mesh(mergeGeometries(posts, false)!, WOOD);
  postMesh.castShadow = true;
  postMesh.receiveShadow = true;
  const boardMat = new THREE.MeshStandardMaterial({
    map: makeSignTexture(),
    roughness: 0.8,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  const boardMesh = new THREE.Mesh(mergeGeometries(boards, false)!, boardMat);
  boardMesh.castShadow = true;
  boardMesh.receiveShadow = true;
  group.add(postMesh, boardMesh);
  return group;
}

function makeWell(): THREE.Mesh {
  const ring = new THREE.CylinderGeometry(0.85, 0.95, 0.7, 10, 1, true);
  ring.translate(0, terrainHeight(0, -2) + 0.35, -2);
  const lip = new THREE.TorusGeometry(0.9, 0.08, 6, 12);
  lip.rotateX(Math.PI / 2);
  lip.translate(0, terrainHeight(0, -2) + 0.7, -2);
  const postL = new THREE.CylinderGeometry(0.06, 0.06, 1.1, 5);
  postL.translate(-0.7, terrainHeight(0, -2) + 1.15, -2);
  const postR = new THREE.CylinderGeometry(0.06, 0.06, 1.1, 5);
  postR.translate(0.7, terrainHeight(0, -2) + 1.15, -2);
  const beam = new THREE.CylinderGeometry(0.05, 0.05, 1.5, 5);
  beam.rotateZ(Math.PI / 2);
  beam.translate(0, terrainHeight(0, -2) + 1.65, -2);
  const geo = mergeGeometries([ring, lip, postL, postR, beam], false)!;
  const mesh = new THREE.Mesh(geo, standard(0x8d7a68, 0.92));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function makeRing(): THREE.Mesh {
  const geos: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const x = Math.cos(a) * 3.3;
    const z = -2 + Math.sin(a) * 3.3;
    const g = new THREE.DodecahedronGeometry(0.28, 0);
    g.translate(x, terrainHeight(x, z) + 0.12, z);
    geos.push(g);
  }
  const mesh = new THREE.Mesh(mergeGeometries(geos, false)!, standard(0x9a8b78, 0.9));
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

function makeCart(): THREE.Mesh {
  const x = 48;
  const z = 10;
  const y = terrainHeight(x, z);
  const bed = new THREE.BoxGeometry(1.8, 0.35, 1.05);
  bed.translate(x, y + 0.55, z);
  const wheelA = new THREE.CylinderGeometry(0.38, 0.38, 0.1, 8);
  wheelA.rotateZ(Math.PI / 2);
  wheelA.translate(x - 0.5, y + 0.38, z + 0.55);
  const wheelB = new THREE.CylinderGeometry(0.38, 0.38, 0.1, 8);
  wheelB.rotateZ(Math.PI / 2);
  wheelB.translate(x + 0.7, y + 0.2, z - 0.4);
  wheelB.rotateX(0.8);
  const shaft = new THREE.BoxGeometry(1.4, 0.08, 0.08);
  shaft.translate(x + 1.3, y + 0.45, z);
  const geo = mergeGeometries([bed, wheelA, wheelB, shaft], false)!;
  const mesh = new THREE.Mesh(geo, DARK_WOOD);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  colliders.push({ kind: 'box', minX: x - 1.1, maxX: x + 1.6, minZ: z - 0.7, maxZ: z + 0.7 });
  return mesh;
}

function grassMaterial(time: { value: number }): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.95,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 ip = position;
        #ifdef USE_INSTANCING
          ip = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        #endif
        float sway = sin(uTime * 1.55 + ip.x * 0.37 + ip.z * 0.29);
        transformed.x += sway * uv.y * 0.16;
        transformed.z += cos(uTime * 1.2 + ip.z * 0.31) * uv.y * 0.11;`,
      );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <clipping_planes_fragment>',
      `#include <clipping_planes_fragment>
      if (length(vViewPosition) < 1.5) discard;`,
    );
  };
  return mat;
}

function makeGrass(time: { value: number }): THREE.InstancedMesh {
  const card = new THREE.PlaneGeometry(0.38, 0.72, 1, 3);
  card.translate(0, 0.36, 0);
  const cross = card.clone();
  cross.rotateY(Math.PI / 2);
  const geo = mergeGeometries([card, cross], false)!;
  const count = 2600;
  const mesh = new THREE.InstancedMesh(geo, grassMaterial(time), count);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  const dummy = new THREE.Object3D();
  const gold = new THREE.Color(0xd2ae4e);
  const olive = new THREE.Color(0x6e6c2c);
  let placed = 0;
  let guard = 0;
  while (placed < count && guard < count * 12) {
    guard++;
    const x = -185 + ((guard * 47) % 370);
    const z = -170 + ((guard * 91) % 340);
    if (insideMesa(x, z) || roadMask(x, z) > 0.35 || riverBed(x, z) > 0.4) continue;
    if (x >= OVERLOOK_PLATEAU.minX && x <= OVERLOOK_PLATEAU.maxX && z >= OVERLOOK_PLATEAU.minZ && z <= OVERLOOK_PLATEAU.maxZ) continue;
    if (mesaProximity(x, z) > 0.55) continue;
    if (Math.hypot(x - HOLE.x, z - HOLE.z) < HOLE.radius * 0.7) continue;
    if (Math.hypot(x - CAMP.x, z - CAMP.z) < 8) continue;
    dummy.position.set(x, terrainHeight(x, z), z);
    dummy.rotation.set(0, guard * 0.7, 0);
    const s = 0.55 + ((guard * 13) % 10) * 0.06;
    dummy.scale.set(s, 0.7 + ((guard * 5) % 8) * 0.08, s);
    dummy.updateMatrix();
    mesh.setMatrixAt(placed, dummy.matrix);
    const col = gold.clone().lerp(olive, (guard % 17) / 16);
    mesh.setColorAt(placed, col);
    placed++;
  }
  mesh.count = placed;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  return mesh;
}

function makeChest(x: number, z: number): { base: THREE.Mesh; lid: THREE.Mesh } {
  const y = terrainHeight(x, z);
  const baseGeo = new THREE.BoxGeometry(0.92, 0.42, 0.58);
  baseGeo.translate(0, 0.21, 0);
  const base = new THREE.Mesh(baseGeo, DARK_WOOD);
  base.position.set(x, y, z);
  base.castShadow = true;
  base.receiveShadow = true;
  const lidGeo = new THREE.BoxGeometry(0.96, 0.16, 0.6);
  lidGeo.translate(0, 0.08, -0.3);
  const lid = new THREE.Mesh(lidGeo, WOOD);
  lid.position.set(x, y + 0.42, z + 0.3);
  lid.castShadow = true;
  return { base, lid };
}

function makeChests(scene: THREE.Scene): ChestState[] {
  const specs = [
    { id: 'chest-sun', name: 'Sun-bleached chest', x: SUN_CHEST.x, z: SUN_CHEST.z },
    { id: 'chest-thorn', name: 'Thorn-stamped chest', x: -132, z: 30 },
    { id: 'chest-salt', name: 'Salt chest', x: 16, z: 146 },
  ];
  return specs.map((spec) => {
    const parts = makeChest(spec.x, spec.z);
    const pick = { kind: 'chest', id: spec.id, name: spec.name };
    parts.base.userData.pick = pick;
    parts.lid.userData.pick = pick;
    scene.add(parts.base, parts.lid);
    return { ...spec, open: false, base: parts.base, lid: parts.lid };
  });
}

function makeProps(scene: THREE.Scene): {
  list: PropState[];
  bannerTime: { value: number };
  bannerBoost: { value: number };
} {
  const bannerTime = { value: 0 };
  const bannerBoost = { value: 0.15 };
  const list: PropState[] = [];

  const pole = new THREE.CylinderGeometry(0.05, 0.06, 2.1, 5);
  const yb = terrainHeight(-137, 9);
  pole.translate(-137, yb + 1.05, 9);
  const poleMesh = new THREE.Mesh(pole, WOOD);
  poleMesh.castShadow = true;
  poleMesh.userData.pick = { kind: 'prop', id: 'banner', name: 'Camp banner' };
  scene.add(poleMesh);
  const flag = new THREE.PlaneGeometry(1.15, 0.7, 1, 4);
  flag.translate(0.6, 0, 0);
  const flagMat = new THREE.MeshStandardMaterial({
    color: 0x8d2e24,
    roughness: 0.8,
    side: THREE.DoubleSide,
  });
  flagMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = bannerTime;
    shader.uniforms.uBoost = bannerBoost;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uBoost;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed.z += sin(uTime * 2.4 + uv.x * 5.0) * uv.x * (0.08 + uBoost * 0.22);
        transformed.y += sin(uTime * 1.7 + uv.x * 3.0) * uv.x * 0.04;`,
      );
  };
  const flagMesh = new THREE.Mesh(flag, flagMat);
  flagMesh.position.set(-137, yb + 1.7, 9);
  scene.add(flagMesh);
  flagMesh.userData.pick = { kind: 'prop', id: 'banner', name: 'Camp banner' };
  list.push({ id: 'banner', name: 'Camp banner', x: -137, z: 9, kind: 'banner', mesh: flagMesh, pulse: 0 });

  const drumY = terrainHeight(-154, 20);
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.42, 0.32, 10), HIDE);
  drum.position.set(-154, drumY + 0.28, 20);
  drum.castShadow = true;
  scene.add(drum);
  drum.userData.pick = { kind: 'prop', id: 'drum', name: 'Hide drum' };
  list.push({ id: 'drum', name: 'Hide drum', x: -154, z: 20, kind: 'drum', mesh: drum, pulse: 0 });

  const sackY = terrainHeight(-138, 27);
  const sack = new THREE.Mesh(new THREE.SphereGeometry(0.32, 8, 6), HIDE);
  sack.scale.set(0.85, 1.15, 0.8);
  sack.position.set(-138, sackY + 0.32, 27);
  sack.castShadow = true;
  scene.add(sack);
  sack.userData.pick = { kind: 'prop', id: 'sack', name: 'Water sack' };
  list.push({ id: 'sack', name: 'Water sack', x: -138, z: 27, kind: 'sack', mesh: sack, pulse: 0 });

  return { list, bannerTime, bannerBoost };
}

function makeFire(): { group: THREE.Group } {
  const group = new THREE.Group();
  const y = terrainHeight(CAMP.x, CAMP.z);
  group.position.set(CAMP.x, y + 0.15, CAMP.z);
  const logs = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 0.9, 5), DARK_WOOD);
  logs.rotation.z = Math.PI / 2;
  logs.rotation.y = 0.4;
  group.add(logs);
  const mat = new THREE.MeshBasicMaterial({
    color: 0xff7a2a,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  for (let i = 0; i < 3; i++) {
    const flame = new THREE.PlaneGeometry(0.45, 0.8);
    flame.translate(0, 0.55, 0);
    const mesh = new THREE.Mesh(flame, mat);
    mesh.rotation.y = (i / 3) * Math.PI;
    group.add(mesh);
  }
  return { group };
}

function makeDust(): THREE.Points {
  const count = 320;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = SPAWN.x + (Math.random() - 0.5) * 30;
    positions[i * 3 + 1] = 1 + Math.random() * 4;
    positions[i * 3 + 2] = SPAWN.z + (Math.random() - 0.5) * 30;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({
    color: 0xe6c49a,
    size: 0.08,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });
  return new THREE.Points(geo, mat);
}

function makeCreatures(): { birds: THREE.InstancedMesh; beasts: THREE.InstancedMesh; update(time: number): void } {
  const body = new THREE.SphereGeometry(0.18, 6, 4);
  body.scale(0.6, 0.35, 1);
  const wing = new THREE.BoxGeometry(0.7, 0.04, 0.22);
  const geo = mergeGeometries([body, wing], false)!;
  const birdMat = standard(0x3e342c, 0.7);
  const birds = new THREE.InstancedMesh(geo, birdMat, 9);
  birds.castShadow = false;
  birds.userData.pickKind = 'bird';
  const beastBody = new THREE.BoxGeometry(1.1, 0.55, 0.45);
  beastBody.translate(0, 0.7, 0);
  const head = new THREE.BoxGeometry(0.28, 0.22, 0.4);
  head.translate(0.55, 0.85, 0);
  const leg = new THREE.BoxGeometry(0.1, 0.45, 0.1);
  const legs: THREE.BufferGeometry[] = [beastBody, head];
  for (const sx of [-0.35, 0.35]) {
    for (const sz of [-0.14, 0.14]) {
      const l = leg.clone();
      l.translate(sx, 0.22, sz);
      legs.push(l);
    }
  }
  const beastGeo = mergeGeometries(legs, false)!;
  const beastMat = standard(0x6a5438, 0.9);
  const beasts = new THREE.InstancedMesh(beastGeo, beastMat, 3);
  beasts.castShadow = false;
  beasts.userData.pickKind = 'beast';
  const dummy = new THREE.Object3D();
  const birdPaths = [
    { cx: 10, cz: -20, r: 28, y: 18, speed: 0.08, phase: 0 },
    { cx: -20, cz: 30, r: 22, y: 16, speed: 0.11, phase: 1.2 },
    { cx: 40, cz: 40, r: 18, y: 20, speed: 0.09, phase: 2.1 },
    { cx: -60, cz: -10, r: 16, y: 15, speed: 0.13, phase: 0.4 },
    { cx: 0, cz: 80, r: 26, y: 22, speed: 0.07, phase: 3 },
    { cx: 78, cz: -150, r: 34, y: 36, speed: 0.05, phase: 0.6 },
    { cx: 40, cz: -130, r: 26, y: 32, speed: 0.06, phase: 2.4 },
    { cx: 122, cz: 96, r: 18, y: 24, speed: 0.09, phase: 1.1 },
    { cx: 130, cz: 110, r: 14, y: 22, speed: 0.11, phase: 2.8 },
  ];
  const beastPaths = [
    { cx: 30, cz: 40, r: 14, speed: 0.05, phase: 0.2 },
    { cx: -70, cz: 60, r: 12, speed: 0.04, phase: 1.4 },
    { cx: 70, cz: -40, r: 11, speed: 0.045, phase: 2.2 },
  ];
  return {
    birds,
    beasts,
    update(time: number) {
      birdPaths.forEach((p, i) => {
        const a = time * p.speed + p.phase;
        const x = p.cx + Math.cos(a) * p.r;
        const z = p.cz + Math.sin(a) * p.r * 0.75;
        dummy.position.set(x, p.y + Math.sin(time * 2 + i) * 0.4, z);
        dummy.rotation.set(0, -a + Math.PI / 2, Math.sin(time * 8 + i) * 0.35);
        dummy.scale.setScalar(i >= 5 ? 1.7 : 1);
        dummy.updateMatrix();
        birds.setMatrixAt(i, dummy.matrix);
      });
      birds.instanceMatrix.needsUpdate = true;
      beastPaths.forEach((p, i) => {
        const a = time * p.speed + p.phase;
        const x = p.cx + Math.cos(a) * p.r;
        const z = p.cz + Math.sin(a * 2) * p.r * 0.55;
        const nx = p.cx - Math.sin(a) * p.r;
        const nz = p.cz + Math.cos(a * 2) * p.r * 1.1;
        const yaw = Math.atan2(nx - x, nz - z);
        dummy.position.set(x, terrainHeight(x, z), z);
        dummy.rotation.set(0, yaw, 0);
        dummy.position.y += Math.abs(Math.sin(time * 3 + i)) * 0.05;
        dummy.updateMatrix();
        beasts.setMatrixAt(i, dummy.matrix);
      });
      beasts.instanceMatrix.needsUpdate = true;
    },
  };
}
