/** Savanna NPCs: talkers, wanderers, and fighters. Host simulates; the mesh shares the result. */

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CharacterVisual, type RigTemplate } from './actors';
import { terrainHeight } from './terrain';

export const NPC_IDS = ['sella', 'oren', 'vessa', 'skitter', 'thornback', 'warden'] as const;
export type NpcKind = (typeof NPC_IDS)[number];

export interface NpcState {
  id: string;
  kind: NpcKind;
  x: number;
  z: number;
  yaw: number;
  hp: number;
  maxHp: number;
  anim: 'idle' | 'walk' | 'run' | 'attack' | 'hit';
  alive: boolean;
  aggro: boolean;
}

interface Brain {
  state: NpcState;
  visual: CharacterVisual;
  homeX: number;
  homeZ: number;
  cool: number;
  phase: number;
  hostile: boolean;
  talk: boolean;
  aggro: boolean;
  speed: number;
  reach: number;
  damage: number;
  windup: number;
}

const SPAWNS: { id: string; kind: NpcKind; x: number; z: number; hp: number; hostile: boolean; talk: boolean }[] = [
  { id: 'sella', kind: 'sella', x: 10, z: 2, hp: 1, hostile: false, talk: true },
  { id: 'oren', kind: 'oren', x: -140, z: 18, hp: 1, hostile: false, talk: true },
  { id: 'vessa', kind: 'vessa', x: 108, z: -48, hp: 48, hostile: true, talk: true },
  { id: 'skitter-a', kind: 'skitter', x: -8, z: 14, hp: 12, hostile: false, talk: false },
  { id: 'skitter-b', kind: 'skitter', x: 18, z: 150, hp: 12, hostile: false, talk: false },
  { id: 'skitter-c', kind: 'skitter', x: 70, z: -40, hp: 12, hostile: false, talk: false },
  { id: 'thorn-a', kind: 'thornback', x: 116, z: 90, hp: 36, hostile: true, talk: false },
  { id: 'thorn-b', kind: 'thornback', x: 130, z: 104, hp: 36, hostile: true, talk: false },
  { id: 'warden', kind: 'warden', x: 122, z: 96, hp: 140, hostile: true, talk: false },
];

export const NPC_LABEL: Record<NpcKind, string> = {
  sella: 'Sella Reed',
  oren: 'Oren Vale',
  vessa: 'Vessa Thorn',
  skitter: 'Dusk skitter',
  thornback: 'Thornback',
  warden: 'Cairn Warden',
};

export async function loadNpcRigs(): Promise<Record<NpcKind, RigTemplate>> {
  const loader = new GLTFLoader();
  const base = import.meta.env.BASE_URL;
  const entries = await Promise.all(
    NPC_IDS.map(async (id) => {
      const gltf = await loader.loadAsync(`${base}models/${id}.glb`);
      return [id, { scene: gltf.scene, clips: gltf.animations }] as const;
    }),
  );
  return Object.fromEntries(entries) as unknown as Record<NpcKind, RigTemplate>;
}

export class NpcField {
  readonly group = new THREE.Group();
  readonly brains: Brain[] = [];
  private readonly shards: THREE.InstancedMesh;
  readonly shardSpots = [
    { x: 14, z: -8 },
    { x: -30, z: 40 },
    { x: 90, z: -70 },
    { x: 40, z: 120 },
    { x: -120, z: 8 },
  ];
  taken = new Set<number>();

  constructor(rigs: Record<NpcKind, RigTemplate>) {
    for (const spawn of SPAWNS) {
      const visual = new CharacterVisual(rigs[spawn.kind]);
      const y = terrainHeight(spawn.x, spawn.z);
      visual.root.position.set(spawn.x, y, spawn.z);
      visual.root.userData.npcId = spawn.id;
      this.group.add(visual.root);
      this.brains.push({
        state: {
          id: spawn.id,
          kind: spawn.kind,
          x: spawn.x,
          z: spawn.z,
          yaw: 0,
          hp: spawn.hp,
          maxHp: spawn.hp,
          anim: 'idle',
          alive: true,
          aggro: spawn.kind === 'thornback' || spawn.kind === 'warden',
        },
        visual,
        homeX: spawn.x,
        homeZ: spawn.z,
        cool: 0,
        phase: spawn.x * 0.17 + spawn.z * 0.11,
        hostile: spawn.hostile,
        talk: spawn.talk,
        aggro: spawn.kind === 'thornback' || spawn.kind === 'warden',
        windup: 0,
        speed: spawn.kind === 'skitter' ? 3.4 : spawn.kind === 'warden' ? 2.2 : 2.8,
        reach: spawn.kind === 'warden' ? 3.2 : 2.1,
        damage: spawn.kind === 'warden' ? 16 : spawn.kind === 'thornback' ? 10 : spawn.kind === 'vessa' ? 8 : 0,
      });
    }
    const geo = new THREE.OctahedronGeometry(0.28, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0xe7c56a, roughness: 0.35, metalness: 0.15, emissive: 0x6a4a12, emissiveIntensity: 0.35 });
    this.shards = new THREE.InstancedMesh(geo, mat, this.shardSpots.length);
    this.shards.castShadow = false;
    this.group.add(this.shards);
    this.placeShards(0);
  }

  snapshot(): NpcState[] {
    return this.brains.map((brain) => ({ ...brain.state, aggro: brain.aggro }));
  }

  applySnapshot(list: { id: string; x: number; z: number; yaw: number; hp: number; anim: NpcState['anim']; alive: boolean; aggro: boolean }[]): void {
    for (const remote of list) {
      const brain = this.brains.find((item) => item.state.id === remote.id);
      if (!brain) continue;
      brain.state.x = remote.x;
      brain.state.z = remote.z;
      brain.state.yaw = remote.yaw;
      brain.state.hp = remote.hp;
      brain.state.anim = remote.anim;
      brain.state.alive = remote.alive;
      brain.state.aggro = remote.aggro;
      brain.aggro = remote.aggro;
      brain.visual.root.visible = remote.alive;
    }
  }

  nearestTalk(x: number, z: number): Brain | null {
    let best: Brain | null = null;
    let bestD = 2.8;
    for (const brain of this.brains) {
      if (!brain.talk || !brain.state.alive) continue;
      const d = Math.hypot(brain.state.x - x, brain.state.z - z);
      if (d < bestD) {
        best = brain;
        bestD = d;
      }
    }
    return best;
  }

  setAggro(id: string, on: boolean): void {
    const brain = this.brains.find((item) => item.state.id === id);
    if (!brain) return;
    brain.aggro = on;
    brain.state.aggro = on;
  }

  hit(id: string, amount: number): NpcState | null {
    const brain = this.brains.find((item) => item.state.id === id);
    if (!brain || !brain.state.alive || (brain.talk && !brain.hostile)) return null;
    if (brain.hostile) brain.aggro = true;
    brain.state.hp = Math.max(0, brain.state.hp - amount);
    brain.visual.playClip('hit');
    brain.state.anim = 'hit';
    if (brain.state.hp <= 0) {
      brain.state.alive = false;
      brain.visual.root.visible = false;
    }
    return { ...brain.state };
  }

  strikeTarget(x: number, z: number, yaw: number): Brain | null {
    let best: Brain | null = null;
    let bestD = 2.6;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    for (const brain of this.brains) {
      if (!brain.state.alive || (!brain.aggro && brain.state.kind !== 'skitter')) continue;
      const dx = brain.state.x - x;
      const dz = brain.state.z - z;
      const d = Math.hypot(dx, dz);
      if (d > bestD || d < 0.001) continue;
      if ((dx * fx + dz * fz) / d < 0.15) continue;
      best = brain;
      bestD = d;
    }
    return best;
  }

  pickup(x: number, z: number): number {
    for (let i = 0; i < this.shardSpots.length; i++) {
      if (this.taken.has(i)) continue;
      const spot = this.shardSpots[i];
      if (Math.hypot(spot.x - x, spot.z - z) < 1.7) {
        this.taken.add(i);
        this.placeShards(0);
        return i;
      }
    }
    return -1;
  }

  /** Host and solo step. Returns damage dealt to the local player this frame. */
  update(dt: number, time: number, player: { x: number; z: number }, canFight: boolean): number {
    let hurt = 0;
    for (const brain of this.brains) {
      if (!brain.state.alive) continue;
      brain.cool = Math.max(0, brain.cool - dt);
      const dx = player.x - brain.state.x;
      const dz = player.z - brain.state.z;
      const dist = Math.hypot(dx, dz);
      let moving = false;
      let running = false;
      if (brain.state.kind === 'skitter') {
        if (dist < 7) {
          brain.state.x -= (dx / Math.max(dist, 0.001)) * brain.speed * dt;
          brain.state.z -= (dz / Math.max(dist, 0.001)) * brain.speed * dt;
          brain.state.yaw = Math.atan2(-dx, -dz);
          moving = true;
          running = true;
        } else {
          this.wander(brain, dt, time, 0.55);
          moving = true;
        }
      } else if (brain.aggro && canFight && dist < (brain.state.kind === 'warden' ? 18 : 11)) {
        brain.state.yaw = Math.atan2(dx, dz);
        if (brain.windup > 0) {
          brain.windup -= dt;
          if (brain.windup <= 0 && dist <= brain.reach + 0.6) hurt += brain.damage;
        } else if (dist > brain.reach) {
          const rush = brain.state.kind === 'thornback' && dist < 8 ? brain.speed * 1.85 : brain.speed;
          brain.state.x += (dx / dist) * rush * dt;
          brain.state.z += (dz / dist) * rush * dt;
          moving = true;
          running = rush > brain.speed + 0.1;
        } else if (brain.cool <= 0) {
          brain.visual.attack();
          brain.state.anim = 'attack';
          brain.cool = brain.state.kind === 'warden' ? 2.1 : brain.state.kind === 'thornback' ? 1.35 : 1.05;
          brain.windup = brain.state.kind === 'warden' ? 0.55 : 0.28;
        }
      } else if (!brain.talk) {
        this.wander(brain, dt, time, 0.7);
        moving = true;
      } else if (dist < 6) {
        brain.state.yaw = Math.atan2(dx, dz);
      }
      if (!brain.visual.attacking) {
        const clip = !moving ? 'idle' : running ? 'run' : 'walk';
        brain.visual.updateLocal(dt, clip);
        brain.state.anim = clip;
      } else {
        brain.visual.updateLocal(dt, brain.state.anim === 'attack' ? 'idle' : brain.state.anim);
      }
      const y = terrainHeight(brain.state.x, brain.state.z);
      brain.visual.root.position.set(brain.state.x, y, brain.state.z);
      brain.visual.root.rotation.y = brain.state.yaw;
    }
    this.placeShards(time);
    return hurt;
  }

  /** Members pose from the host snapshot without running AI. */
  follow(dt: number): void {
    for (const brain of this.brains) {
      brain.visual.root.visible = brain.state.alive;
      if (!brain.state.alive) continue;
      const y = terrainHeight(brain.state.x, brain.state.z);
      brain.visual.root.position.set(brain.state.x, y, brain.state.z);
      brain.visual.root.rotation.y = brain.state.yaw;
      if (brain.state.anim === 'attack' && !brain.visual.attacking) brain.visual.attack();
      else if (brain.state.anim === 'hit' && brain.visual.current !== 'hit') brain.visual.playClip('hit');
      else if (brain.state.anim !== 'attack' && brain.state.anim !== 'hit') brain.visual.updateLocal(dt, brain.state.anim);
      else brain.visual.updateLocal(dt, 'idle');
    }
  }

  private wander(brain: Brain, dt: number, time: number, pace: number): void {
    const ang = time * 0.15 + brain.phase;
    const tx = brain.homeX + Math.cos(ang) * 6;
    const tz = brain.homeZ + Math.sin(ang * 0.8) * 6;
    const dx = tx - brain.state.x;
    const dz = tz - brain.state.z;
    const dist = Math.hypot(dx, dz) || 1;
    brain.state.x += (dx / dist) * brain.speed * pace * dt;
    brain.state.z += (dz / dist) * brain.speed * pace * dt;
    brain.state.yaw = Math.atan2(dx, dz);
  }

  private placeShards(time: number): void {
    const dummy = new THREE.Object3D();
    this.shardSpots.forEach((spot, i) => {
      if (this.taken.has(i)) {
        dummy.scale.setScalar(0);
      } else {
        dummy.scale.setScalar(1);
        dummy.position.set(spot.x, terrainHeight(spot.x, spot.z) + 0.55 + Math.sin(time * 2 + i) * 0.08, spot.z);
        dummy.rotation.y = time * 0.8 + i;
      }
      dummy.updateMatrix();
      this.shards.setMatrixAt(i, dummy.matrix);
    });
    this.shards.instanceMatrix.needsUpdate = true;
  }
}
