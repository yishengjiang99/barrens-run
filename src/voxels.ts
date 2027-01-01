/** Diggable savanna voxels laid over Dryreach's heightfield. One merged mesh keeps draw calls down. */

import * as THREE from 'three';
import { BLOCK, BLOCK_INFO, isSolid } from './blocks';
import { insideMesa, riverBed, roadMask, terrainHeight } from './terrain';

export const VOXEL_RADIUS = 22;
const Y_MIN = -10;
const Y_MAX = 28;
const SAVE_KEY = 'dryreach-voxels-v1';

const FACES: { dir: [number, number, number]; corners: [number, number, number][]; shade: number }[] = [
  { dir: [0, 0, 1], shade: 0.9, corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { dir: [0, 0, -1], shade: 0.9, corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] },
  { dir: [1, 0, 0], shade: 0.82, corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
  { dir: [-1, 0, 0], shade: 0.82, corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  { dir: [0, 1, 0], shade: 1.0, corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
  { dir: [0, -1, 0], shade: 0.62, corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
];

function key(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

export interface VoxelHit {
  x: number;
  y: number;
  z: number;
  blockId: number;
  placeX: number;
  placeY: number;
  placeZ: number;
}

export class VoxelWorld {
  readonly mesh: THREE.Mesh;
  readonly highlight: THREE.LineSegments;
  readonly focus = new THREE.Vector3();
  radius = VOXEL_RADIUS;
  dirty = true;
  private mods = new Map<string, number>();
  private lastCx = 9999;
  private lastCz = 9999;

  constructor() {
    const geo = new THREE.BufferGeometry();
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.94,
      metalness: 0,
      flatShading: true,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.02, 1.02, 1.02));
    this.highlight = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0xf6efe2 }));
    this.highlight.visible = false;
    this.load();
  }

  follow(x: number, z: number): void {
    this.focus.set(x, 0, z);
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    if (Math.abs(cx - this.lastCx) >= 3 || Math.abs(cz - this.lastCz) >= 3) {
      this.lastCx = cx;
      this.lastCz = cz;
      this.dirty = true;
    }
    if (this.dirty) this.rebuild();
  }

  getBlock(x: number, y: number, z: number): number {
    if (y < Y_MIN || y > Y_MAX) return BLOCK.AIR;
    const k = key(x, y, z);
    if (this.mods.has(k)) return this.mods.get(k)!;
    return this.procedural(x, y, z);
  }

  setBlock(x: number, y: number, z: number, id: number, persist = true): boolean {
    if (y < Y_MIN || y > Y_MAX) return false;
    if (!BLOCK_INFO[id]) return false;
    const prev = this.getBlock(x, y, z);
    if (prev === id) return false;
    const generated = this.procedural(x, y, z);
    const k = key(x, y, z);
    if (id === generated) this.mods.delete(k);
    else this.mods.set(k, id);
    this.dirty = true;
    if (persist) this.save();
    return true;
  }

  groundHeight(x: number, z: number): number {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    if (Math.hypot(x - this.focus.x, z - this.focus.z) > this.radius + 1) return terrainHeight(x, z);
    for (let y = Y_MAX; y >= Y_MIN; y--) {
      if (isSolid(this.getBlock(ix, y, iz))) return y + 1;
    }
    return terrainHeight(x, z) - 6;
  }

  collides(x: number, y: number, z: number, radius: number, height: number): boolean {
    const minX = Math.floor(x - radius);
    const maxX = Math.floor(x + radius);
    const minY = Math.floor(y + 0.05);
    const maxY = Math.floor(y + height - 0.05);
    const minZ = Math.floor(z - radius);
    const maxZ = Math.floor(z + radius);
    for (let ix = minX; ix <= maxX; ix++) {
      for (let iy = minY; iy <= maxY; iy++) {
        for (let iz = minZ; iz <= maxZ; iz++) {
          if (isSolid(this.getBlock(ix, iy, iz))) return true;
        }
      }
    }
    return false;
  }

  raycast(origin: THREE.Vector3, dir: THREE.Vector3, maxDist = 6): VoxelHit | null {
    const step = 0.08;
    let prev = { x: Math.floor(origin.x), y: Math.floor(origin.y), z: Math.floor(origin.z) };
    for (let t = 0; t <= maxDist; t += step) {
      const px = origin.x + dir.x * t;
      const py = origin.y + dir.y * t;
      const pz = origin.z + dir.z * t;
      const x = Math.floor(px);
      const y = Math.floor(py);
      const z = Math.floor(pz);
      const id = this.getBlock(x, y, z);
      if (isSolid(id)) {
        return { x, y, z, blockId: id, placeX: prev.x, placeY: prev.y, placeZ: prev.z };
      }
      prev = { x, y, z };
    }
    return null;
  }

  setHighlight(hit: VoxelHit | null, progress = 0): void {
    if (!hit) {
      this.highlight.visible = false;
      return;
    }
    this.highlight.visible = true;
    this.highlight.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
    const pulse = 1 + progress * 0.06;
    this.highlight.scale.setScalar(pulse);
  }

  edits(): [string, number][] {
    return [...this.mods.entries()];
  }

  applyRemote(x: number, y: number, z: number, id: number): void {
    this.setBlock(x, y, z, id, true);
  }

  private procedural(x: number, y: number, z: number): number {
    if (insideMesa(x + 0.5, z + 0.5) && terrainHeight(x + 0.5, z + 0.5) < 4) {
      // Mesa walls stay the authored cliffs. The walkable cap still voxelizes.
    }
    const surface = Math.floor(terrainHeight(x + 0.5, z + 0.5));
    if (y > surface) return BLOCK.AIR;
    if (y < surface - 7) return BLOCK.AIR;
    const sand = riverBed(x + 0.5, z + 0.5) > 0.35 || roadMask(x + 0.5, z + 0.5) > 0.55;
    const mesa = insideMesa(x + 0.5, z + 0.5);
    if (y === surface) {
      if (mesa) return BLOCK.REDSTONE;
      if (sand) return BLOCK.SAND;
      return BLOCK.GRASS;
    }
    if (y >= surface - 2) return mesa ? BLOCK.REDSTONE : BLOCK.DIRT;
    return mesa ? BLOCK.REDSTONE : BLOCK.STONE;
  }

  private rebuild(): void {
    this.dirty = false;
    const positions: number[] = [];
    const colors: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];
    const cx = Math.floor(this.focus.x);
    const cz = Math.floor(this.focus.z);
    const r = Math.ceil(this.radius);
    let vert = 0;
    for (let x = cx - r; x <= cx + r; x++) {
      for (let z = cz - r; z <= cz + r; z++) {
        if (Math.hypot(x + 0.5 - this.focus.x, z + 0.5 - this.focus.z) > this.radius) continue;
        const surface = Math.floor(terrainHeight(x + 0.5, z + 0.5));
        const y0 = Math.max(Y_MIN, surface - 7);
        const y1 = Math.min(Y_MAX, surface + 6);
        for (let y = y0; y <= y1; y++) {
          const id = this.getBlock(x, y, z);
          if (!isSolid(id)) continue;
          const info = BLOCK_INFO[id];
          const rgb = new THREE.Color(info.color);
          for (const face of FACES) {
            const nx = x + face.dir[0];
            const ny = y + face.dir[1];
            const nz = z + face.dir[2];
            if (isSolid(this.getBlock(nx, ny, nz))) continue;
            for (const c of face.corners) {
              positions.push(x + c[0], y + c[1], z + c[2]);
              colors.push(rgb.r * face.shade, rgb.g * face.shade, rgb.b * face.shade);
              normals.push(face.dir[0], face.dir[1], face.dir[2]);
            }
            indices.push(vert, vert + 1, vert + 2, vert, vert + 2, vert + 3);
            vert += 4;
          }
        }
      }
    }
    const geo = this.mesh.geometry;
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setIndex(indices);
    geo.computeBoundingSphere();
  }

  private save(): void {
    localStorage.setItem(SAVE_KEY, JSON.stringify([...this.mods.entries()]));
  }

  private load(): void {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return;
      const rows = JSON.parse(raw) as [string, number][];
      if (!Array.isArray(rows)) return;
      for (const [k, id] of rows) {
        if (typeof k === 'string' && BLOCK_INFO[id]) this.mods.set(k, id);
      }
    } catch {
      /* Fresh ground. */
    }
  }
}

