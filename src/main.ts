import * as THREE from 'three';
import {
  CHAR_IDS,
  CharacterVisual,
  type CharId,
  type ClipName,
  loadRigs,
  type RigTemplate,
} from './actors';
import { SavannaAudio, type SfxId } from './audio';
import { Input } from './input';
import { RoomClient, type SfxEvent, type Snapshot } from './net';
import { ProximityVoice } from './voice';
import { FIRST_PUBLIC_ROOM, ROOM_CAPACITY, clientRoomAfterFull } from './rooms';
import { computeSpatialParams } from './spatial';
import { CAMP, HOLE, MESAS, lobbySlot, lobbySpawn, resolveCollision, smoothstep, terrainHeight } from './terrain';
import { BLOCK, BLOCK_INFO, HOTBAR_DEFAULTS } from './blocks';
import { Pack } from './pack';
import { VOXEL_RADIUS, VoxelWorld, type VoxelHit } from './voxels';
import { bindLandscapeShell, currentViewport, lockLandscape } from './landscape';
import { OASIS_BRIDGE, OVERLOOK_PLATEAU, ZONES, dominantZone, zoneWeights } from './zones';
import { buildWorld, type ChestState, type PropState, type WorldHandles } from './world';
import { loadNpcRigs, NpcField, NPC_LABEL } from './npcs';
import { QuestLog } from './quest';
import { DAY_SECONDS, daylight, dayPhase, nightAmount } from './day';
import type { NpcHit, NpcSync } from './net';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const menuEl = document.getElementById('menu') as HTMLDivElement;
const hudEl = document.getElementById('hud') as HTMLDivElement;
const enterBtn = document.getElementById('enter') as HTMLButtonElement;
const nameInput = document.getElementById('walker-name') as HTMLInputElement;
const codeInput = document.getElementById('code') as HTMLInputElement;
const roomInfo = document.getElementById('room-info') as HTMLParagraphElement;
const roomCodeEl = document.getElementById('room-code') as HTMLElement;
const shareEl = document.getElementById('share') as HTMLElement;
const bootStatus = document.getElementById('boot-status') as HTMLParagraphElement;
const roomLabel = document.getElementById('room-label') as HTMLDivElement;
const promptEl = document.getElementById('prompt') as HTMLDivElement;
const toastEl = document.getElementById('toast') as HTMLDivElement;
const muteBtn = document.getElementById('mute') as HTMLButtonElement;
const micBtn = document.getElementById('mic') as HTMLButtonElement;
const micNote = document.getElementById('mic-note') as HTMLParagraphElement;
const micLive = document.getElementById('mic-live') as HTMLSpanElement;
const namesEl = document.getElementById('names') as HTMLDivElement;
const mapEl = document.getElementById('map') as HTMLCanvasElement;
const lookModeSel = document.getElementById('look-mode') as HTMLSelectElement;
const sensInput = document.getElementById('sensitivity') as HTMLInputElement;
const sensValue = document.getElementById('sens-value') as HTMLOutputElement;
const NAME_KEY = 'dryreach-name';

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

const scene = new THREE.Scene();
scene.background = null;
scene.fog = new THREE.Fog(0xe2a468, 55, 265);
const hemi = new THREE.HemisphereLight(0xcfe0ee, 0xc9a06b, 0.8);
const ambient = new THREE.AmbientLight(0xffe8c4, 0.16);
scene.add(hemi);
scene.add(ambient);
const sun = new THREE.DirectionalLight(0xffdfae, 3.1);
sun.castShadow = true;
sun.shadow.mapSize.set(1536, 1536);
sun.shadow.camera.near = 0.5;
sun.shadow.camera.far = 150;
const shadowSpan = 36;
sun.shadow.camera.left = -shadowSpan;
sun.shadow.camera.right = shadowSpan;
sun.shadow.camera.top = shadowSpan;
sun.shadow.camera.bottom = -shadowSpan;
sun.shadow.bias = -0.0006;
sun.shadow.normalBias = 0.04;
scene.add(sun);

const camera = new THREE.PerspectiveCamera(56, 1, 0.12, 700);
const raycaster = new THREE.Raycaster();
const pointerNdc = new THREE.Vector2();
const selectionRing = new THREE.Mesh(
  new THREE.RingGeometry(0.42, 0.58, 40),
  new THREE.MeshBasicMaterial({
    color: 0xd7a04a,
    transparent: true,
    opacity: 0.82,
    side: THREE.DoubleSide,
    depthWrite: false,
  }),
);
selectionRing.rotation.x = -Math.PI / 2;
selectionRing.visible = false;
selectionRing.renderOrder = 3;
scene.add(selectionRing);
const targetPlate = document.getElementById('target-plate') as HTMLDivElement | null;
const targetNameEl = document.getElementById('target-name') as HTMLElement | null;

type Selection = {
  kind: 'player' | 'chest' | 'prop' | 'bird' | 'beast';
  id: string;
  name: string;
  x: number;
  y: number;
  z: number;
};
let selection: Selection | null = null;
const world: WorldHandles = buildWorld(scene, sun);
const voxels = new VoxelWorld();
const pack = new Pack();
const quest = new QuestLog();
let npcs: NpcField | null = null;
let playerHp = 100;
let hurtCool = 0;
let dayClock = DAY_SECONDS * 0.28;
let dayFrozen: number | null = null;
let npcSend = 0;
const talkEl = document.getElementById('talk') as HTMLDivElement;
const talkName = document.getElementById('talk-name') as HTMLElement;
const talkLine = document.getElementById('talk-line') as HTMLParagraphElement;
const talkTrade = document.getElementById('talk-trade') as HTMLButtonElement;
const questTitle = document.getElementById('quest-title') as HTMLElement;
const questDetail = document.getElementById('quest-detail') as HTMLElement;
const vitalsFill = document.getElementById('vitals-fill') as HTMLElement;
let talkWho: 'oren' | 'sella' | 'vessa' | null = null;
scene.add(voxels.mesh);
scene.add(voxels.highlight);
world.voxelRadius.value = VOXEL_RADIUS;
const input = new Input(canvas);
bindLandscapeShell();
const audio = new SavannaAudio();
const net = new RoomClient();
const voice = new ProximityVoice(audio, () => net.linkIds());

const bootSeat = lobbySpawn(crypto.getRandomValues(new Uint32Array(1))[0] % 6);
const player = {
  x: bootSeat.x,
  y: terrainHeight(bootSeat.x, bootSeat.z),
  flying: false,
  creative: false,
  z: bootSeat.z,
  yaw: 0,
  vy: 0,
  grounded: true,
};
const playerGroup = new THREE.Group();
scene.add(playerGroup);

let camYaw = bootSeat.camYaw;
let camYawGoal = camYaw;
let lobbyAnchor = { x: bootSeat.x, z: bootSeat.z };
player.yaw = Math.atan2(-Math.sin(camYaw), -Math.cos(camYaw));
let pitch = 0.34;
let pitchGoal = pitch;
/** Mouse-look settings, persisted. Drag-look is the default; lock is opt-in. */
const LOOK_MODE_KEY = 'dryreach-look-mode';
const SENS_KEY = 'dryreach-sensitivity';
let lookSensitivity = THREE.MathUtils.clamp(parseFloat(localStorage.getItem(SENS_KEY) || '1') || 1, 0.4, 2.2);
input.lockEnabled = localStorage.getItem(LOOK_MODE_KEY) === 'lock';
lookModeSel.value = input.lockEnabled ? 'lock' : 'drag';
sensInput.value = String(lookSensitivity);
sensValue.textContent = `${lookSensitivity.toFixed(1)}×`;
lookModeSel.addEventListener('change', () => {
  input.lockEnabled = lookModeSel.value === 'lock';
  localStorage.setItem(LOOK_MODE_KEY, input.lockEnabled ? 'lock' : 'drag');
});
sensInput.addEventListener('input', () => {
  lookSensitivity = THREE.MathUtils.clamp(parseFloat(sensInput.value) || 1, 0.4, 2.2);
  sensValue.textContent = `${lookSensitivity.toFixed(1)}×`;
  localStorage.setItem(SENS_KEY, String(lookSensitivity));
});
let selected: CharId = 'outrunner';
let displayName = localStorage.getItem(NAME_KEY) || 'Walker 1';
nameInput.value = displayName;
let menuOpen = true;
let started = false;
let connectedRoom: string | null = null;
/** True when the player chose a code (hash, Create, or Join). Empty means the public chain. */
let explicitRoom = false;
/** Next public room to try. Advances PUB1 → PUB2 when a room is full. */
let publicCode = FIRST_PUBLIC_ROOM;
let roomFull = false;
/** Extra yaw on the chase camera so a run reads from a back quarter, not dead center. */
let shotOffset = 0;
let camDist = 6.9;
let travel = 0;
let camDistGoal = 6.9;
let drawCalls = 0;
let promptText: string | null = null;
let stepPhase = 0;
let stepGait: ClipName | '' = '';
let toastTimer = 0;
let sendAcc = 0;

const look = new THREE.Vector3();
const right = new THREE.Vector3();
const move = new THREE.Vector3();
const camDesired = new THREE.Vector3();
const up = new THREE.Vector3(0, 1, 0);

interface Preview {
  id: CharId;
  el: HTMLElement;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  visual: CharacterVisual;
  holdUntil: number;
}
const previews = new Map<CharId, Preview>();
let rigs: Record<CharId, RigTemplate> | null = null;
let visual: CharacterVisual | null = null;
let spawned: CharId | null = null;

interface RemoteBody {
  id: string;
  name: string;
  characterId: CharId;
  visual: CharacterVisual;
  group: THREE.Group;
  snaps: { t: number; s: Snapshot }[];
  last: number;
}
const remotes = new Map<string, RemoteBody>();
const remoteBlobs = new Map<string, THREE.Mesh>();

/** Soft contact shadow: grounds a body when the sun shadow is thin or far. */
let blobTex: THREE.CanvasTexture | null = null;
function makeBlobShadow(radius: number): THREE.Mesh {
  if (!blobTex) {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
    g.addColorStop(0, 'rgba(20,10,4,0.85)');
    g.addColorStop(0.62, 'rgba(20,10,4,0.42)');
    g.addColorStop(1, 'rgba(20,10,4,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    blobTex = new THREE.CanvasTexture(c);
  }
  const mat = new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: 0.46 });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(radius * 2, radius * 2), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.renderOrder = 1;
  return mesh;
}
const playerBlob = makeBlobShadow(0.55);
scene.add(playerBlob);

net.onHello = (id, characterId, name) => {
  if (id === net.myId) return;
  ensureRemote(id, characterId, name);
};
net.onSnap = (snap) => {
  if (snap.id === net.myId) return;
  const body = ensureRemote(snap.id, snap.characterId, snap.name);
  if (!body) return;
  body.name = snap.name;
  body.snaps.push({ t: performance.now(), s: snap });
  if (body.snaps.length > 24) body.snaps.shift();
  body.last = performance.now();
};
net.onLeave = (id) => {
  removeRemote(id);
  voice.dropPeer(id);
};
net.onPeerReady = (peer) => voice.attachPeer(peer, net.myId);
net.onPeerGone = () => voice.detachPeer();
net.onRole = (role) => {
  updateRoomLabel();
  if ((role === 'host' || role === 'member') && net.myId && net.myId !== 'local') settleLobby(net.myId);
};
net.onCensus = () => updateRoomLabel();
net.onRoomFull = (room) => {
  const decision = clientRoomAfterFull(room, explicitRoom, ROOM_CAPACITY);
  if (!decision.advanced) {
    roomFull = true;
    showToast(`${room} is full (${ROOM_CAPACITY} travelers).`);
    bootStatus.textContent = `${room} is full.`;
    roomLabel.textContent = `${room} · full`;
    window.setTimeout(() => net.stop(), 0);
    return;
  }
  publicCode = decision.code;
  roomFull = false;
  showToast(`${room} is full. Joining ${decision.code}.`);
  bootStatus.textContent = `${room} is full. Joining ${decision.code}.`;
  window.setTimeout(() => joinRoom(decision.code, false), 40);
};
const sfxReceived: SfxEvent[] = [];
let sfxSeq = 1;
net.onBlock = (edit) => {
  voxels.applyRemote(edit.x, edit.y, edit.z, edit.id);
};
net.onNpcs = (sync: NpcSync) => {
  if (net.role !== 'member' || !npcs) return;
  npcs.applySnapshot(sync.list);
};
net.onNpcHit = (hit: NpcHit) => {
  if (!npcs) return;
  if (net.role === 'member') return;
  applyNpcHit(hit.id, hit.amount, false);
};
net.onLink = (id) => {
  voice.notePeer(id);
  if (net.role === 'host' && npcs) net.sendNpcs(npcPoses());
};
net.onSfx = (event) => {
  const key = `${event.from}:${event.seq}`;
  if (sfxReceived.some((item) => `${item.from}:${item.seq}` === key)) return;
  sfxReceived.push(event);
  if (sfxReceived.length > 32) sfxReceived.shift();
  audio.playSpatial(event.sfxId as SfxId, { x: event.x, y: event.y, z: event.z });
};

function emitSfx(sfxId: SfxId, x: number, y: number, z: number): void {
  audio.playSpatial(sfxId, { x, y, z });
  net.sendSfx({
    type: 'sfx',
    sfxId,
    x,
    y,
    z,
    characterId: selected,
    seq: sfxSeq++,
  });
}

function readHash(): string | null {
  const match = location.hash.match(/room=([A-Za-z0-9]{4})/i);
  return match ? match[1].toUpperCase() : null;
}

function shareLink(code: string): string {
  const url = new URL(location.href);
  url.hash = `room=${code}`;
  return url.toString();
}

function showRoom(code: string, count: number | null = null): void {
  roomInfo.hidden = false;
  roomCodeEl.textContent = count != null && count > 0 ? `${code} · ${count}/${ROOM_CAPACITY}` : code;
  shareEl.textContent = explicitRoom
    ? shareLink(code)
    : 'Shared savanna. When a room holds 6, the next traveler opens the next one.';
}

function joinRoom(code: string, explicit: boolean): void {
  explicitRoom = explicit;
  roomFull = false;
  connectedRoom = code;
  if (explicit) {
    codeInput.value = code;
    location.hash = `room=${code}`;
  } else if (readHash()) {
    history.replaceState(null, '', `${location.pathname}${location.search}`);
  }
  net.stop();
  for (const id of [...remotes.keys()]) removeRemote(id);
  net.start(code, selected, displayName);
  showRoom(code, 1);
  updateRoomLabel();
}

function currentRoom(): string | null {
  const raw = codeInput.value.trim().toUpperCase();
  return /^[A-Z0-9]{4}$/.test(raw) ? raw : null;
}

function makeCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buf = new Uint32Array(4);
  crypto.getRandomValues(buf);
  let s = '';
  for (let i = 0; i < 4; i++) s += alphabet[buf[i] % alphabet.length];
  return s;
}

function selectCharacter(id: CharId): void {
  selected = id;
  for (const card of document.querySelectorAll<HTMLButtonElement>('.card')) {
    card.classList.toggle('selected', card.dataset.char === id);
  }
}

function lerpAnimTime(a: number, b: number, u: number, duration: number): number {
  if (!(duration > 0)) return b;
  let delta = b - a;
  const half = duration * 0.5;
  if (delta > half) delta -= duration;
  if (delta < -half) delta += duration;
  let time = a + delta * u;
  time %= duration;
  if (time < 0) time += duration;
  return time;
}

function lerpAngle(a: number, b: number, t: number): number {
  let delta = b - a;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return a + delta * t;
}

function chaseFrame(dist: number): { x: number; y: number; z: number; ax: number; ay: number; az: number } {
  const lookH = visual ? THREE.MathUtils.clamp(visual.height * 0.62, 0.9, 1.7) : 1.3;
  const hDist = Math.cos(pitch) * dist;
  const behind = camYaw + shotOffset;
  // Centered behind the body, matching mc4's camera. Distance still sets zoom.
  const shoulder = 0;
  const rx = Math.cos(behind) * shoulder;
  const rz = -Math.sin(behind) * shoulder;
  const x = player.x + Math.sin(behind) * hDist + rx;
  const z = player.z + Math.cos(behind) * hDist + rz;
  const y = Math.max(player.y + lookH + Math.sin(pitch) * dist, terrainHeight(x, z) + 0.45);
  return { x, y, z, ax: player.x + rx, ay: player.y + lookH + dist * 0.018, az: player.z + rz };
}

function snapChase(): void {
  const frame = chaseFrame(camDist);
  camera.position.set(frame.x, frame.y, frame.z);
  camera.lookAt(frame.ax, frame.ay, frame.az);
}

function settleLobby(id: string): void {
  const moved = Math.hypot(player.x - lobbyAnchor.x, player.z - lobbyAnchor.z);
  if (moved > 1.5) return;
  const spot = lobbySpawn(lobbySlot(id));
  player.x = spot.x;
  player.z = spot.z;
  player.y = voxels.groundHeight(spot.x, spot.z);
  player.grounded = true;
  player.vy = 0;
  camYaw = spot.camYaw;
  camYawGoal = camYaw;
  player.yaw = Math.atan2(-Math.sin(camYaw), -Math.cos(camYaw));
  lobbyAnchor = { x: spot.x, z: spot.z };
  snapChase();
}

function spawnVisual(): void {
  if (!rigs) return;
  if (visual) playerGroup.remove(visual.root);
  visual = new CharacterVisual(rigs[selected]);
  playerGroup.add(visual.root);
  spawned = selected;
  stepGait = '';
}

function ensureRemote(id: string, characterId: CharId, name: string): RemoteBody | null {
  const existing = remotes.get(id);
  if (existing) return existing;
  if (!rigs) return null;
  const bodyVisual = new CharacterVisual(rigs[characterId]);
  const group = new THREE.Group();
  group.add(bodyVisual.root);
  group.userData.pick = { kind: 'player', id, name };
  scene.add(group);
  const blob = makeBlobShadow(0.55);
  scene.add(blob);
  remoteBlobs.set(id, blob);
  const body: RemoteBody = {
    id,
    name,
    characterId,
    visual: bodyVisual,
    group,
    snaps: [],
    last: performance.now(),
  };
  remotes.set(id, body);
  return body;
}

function removeRemote(id: string): void {
  const body = remotes.get(id);
  if (!body) return;
  scene.remove(body.group);
  const blob = remoteBlobs.get(id);
  if (blob) {
    scene.remove(blob);
    remoteBlobs.delete(id);
  }
  remotes.delete(id);
}

function updateRemotes(): void {
  const now = performance.now();
  for (const body of [...remotes.values()]) {
    if (!body.visual) continue;
    if (now - body.last > 3000 && body.snaps.length) {
      removeRemote(body.id);
      continue;
    }
    const snaps = body.snaps;
    if (!snaps.length) continue;
    const renderT = now - 100;
    let a = snaps[0];
    let b = snaps[0];
    for (let i = 0; i < snaps.length; i++) {
      if (snaps[i].t <= renderT) {
        a = snaps[i];
        b = snaps[Math.min(i + 1, snaps.length - 1)];
      }
    }
    const span = Math.max(1, b.t - a.t);
    const u = THREE.MathUtils.clamp((renderT - a.t) / span, 0, 1);
    body.group.position.set(
      a.s.position[0] + (b.s.position[0] - a.s.position[0]) * u,
      a.s.position[1] + (b.s.position[1] - a.s.position[1]) * u,
      a.s.position[2] + (b.s.position[2] - a.s.position[2]) * u,
    );
    body.group.rotation.y = lerpAngle(a.s.yaw, b.s.yaw, u);
    const blob = remoteBlobs.get(body.id);
    if (blob) {
      const bx = body.group.position.x;
      const bz = body.group.position.z;
      const bg = terrainHeight(bx, bz);
      const air = THREE.MathUtils.clamp(body.group.position.y - bg, 0, 3);
      blob.position.set(bx, bg + 0.03, bz);
      (blob.material as THREE.MeshBasicMaterial).opacity = THREE.MathUtils.clamp(0.46 - air * 0.11, 0.1, 0.46);
      const bs = 1 + air * 0.18;
      blob.scale.set(bs, bs, 1);
    }
    const clip = body.visual.actions[b.s.anim]?.getClip();
    const animTime = lerpAnimTime(a.s.animTime, b.s.animTime, u, clip?.duration ?? 0);
    body.visual.applyRemote(b.s.anim, animTime);
  }
}

function footfalls(gait: ClipName): void {
  if (!visual) return;
  if (gait !== 'walk' && gait !== 'run' && gait !== 'strafe_left' && gait !== 'strafe_right') {
    stepGait = '';
    return;
  }
  if (visual.attacking && (visual.current === 'attack' || visual.current === 'hit')) return;
  const action = visual.actions[gait];
  const dur = Math.max(0.001, action.getClip().duration);
  const frac = (action.time % dur) / dur;
  if (stepGait !== gait) {
    stepGait = gait;
    stepPhase = frac;
    if (frac < 0.2) stepSfx(gait === 'run');
    return;
  }
  const prev = stepPhase;
  // Contacts sit on the footfalls of the in-place cycle.
  // Heel strikes sit on the contact poses, a quarter and three quarters through the cycle.
  for (const mark of [0.25, 0.75]) {
    const wrapped = frac < prev - 0.2;
    if (!wrapped && prev < mark && frac >= mark) stepSfx(gait === 'run');
    if (wrapped && (prev < mark || frac >= mark)) stepSfx(gait === 'run');
  }
  stepPhase = frac;
}

function stepSfx(run: boolean): void {
  const n = (audio.footsteps + 1) % 3;
  const id: SfxId = n === 1 ? 'footstep_1' : n === 2 ? 'footstep_2' : 'footstep_3';
  audio.footstep(run, { x: player.x, y: player.y, z: player.z });
  net.sendSfx({
    type: 'sfx',
    sfxId: id,
    x: player.x,
    y: player.y,
    z: player.z,
    characterId: selected,
    seq: sfxSeq++,
  });
}

const CLICK_USE = 4;
const instanceMatrix = new THREE.Matrix4();
const instancePos = new THREE.Vector3();

function instancePoint(mesh: THREE.InstancedMesh, index: number): THREE.Vector3 {
  mesh.getMatrixAt(index, instanceMatrix);
  return instancePos.setFromMatrixPosition(instanceMatrix);
}

function pickFromObject(hit: THREE.Intersection): Selection | null {
  const pickKind = hit.object.userData.pickKind as string | undefined;
  if ((pickKind === 'bird' || pickKind === 'beast') && hit.instanceId != null) {
    const mesh = hit.object as THREE.InstancedMesh;
    const p = instancePoint(mesh, hit.instanceId).clone();
    return {
      kind: pickKind,
      id: `${pickKind}-${hit.instanceId}`,
      name: pickKind === 'bird' ? (hit.instanceId >= 5 ? 'Vulture' : 'Plains bird') : 'Grazer',
      x: p.x,
      y: p.y,
      z: p.z,
    };
  }
  let obj: THREE.Object3D | null = hit.object;
  while (obj) {
    const pick = obj.userData.pick as { kind?: string; id?: string; name?: string } | undefined;
    if (pick?.kind === 'chest' && pick.id) {
      const chest = world.chests.find((c) => c.id === pick.id);
      if (chest) {
        return { kind: 'chest', id: chest.id, name: chest.name, x: chest.x, y: terrainHeight(chest.x, chest.z) + 0.4, z: chest.z };
      }
    }
    if (pick?.kind === 'prop' && pick.id) {
      const prop = world.props.find((item) => item.id === pick.id);
      if (prop) {
        return { kind: 'prop', id: prop.id, name: prop.name, x: prop.x, y: terrainHeight(prop.x, prop.z) + 0.5, z: prop.z };
      }
    }
    if (pick?.kind === 'player' && pick.id) {
      const body = remotes.get(pick.id);
      if (body) {
        return {
          kind: 'player',
          id: body.id,
          name: body.name,
          x: body.group.position.x,
          y: body.group.position.y + 1,
          z: body.group.position.z,
        };
      }
    }
    obj = obj.parent;
  }
  return null;
}

function rayPick(clientX: number, clientY: number): Selection | null {
  const rect = canvas.getBoundingClientRect();
  pointerNdc.x = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
  pointerNdc.y = -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
  raycaster.setFromCamera(pointerNdc, camera);
  const list: THREE.Object3D[] = [world.creatures.birds, world.creatures.beasts];
  for (const body of remotes.values()) list.push(body.group);
  for (const chest of world.chests) list.push(chest.base, chest.lid);
  for (const prop of world.props) list.push(prop.mesh);
  const hits = raycaster.intersectObjects(list, true);
  for (const hit of hits) {
    const found = pickFromObject(hit);
    if (found) return found;
  }
  return null;
}

function showSelection(next: Selection | null): void {
  selection = next;
  if (targetPlate && targetNameEl) {
    targetPlate.hidden = !next;
    targetNameEl.textContent = next?.name ?? '';
  }
  selectionRing.visible = !!next;
  if (next) selectionRing.position.set(next.x, terrainHeight(next.x, next.z) + 0.07, next.z);
}

function refreshSelection(): void {
  if (!selection) {
    selectionRing.visible = false;
    return;
  }
  if (selection.kind === 'player') {
    const body = remotes.get(selection.id);
    if (!body) {
      showSelection(null);
      return;
    }
    selection.x = body.group.position.x;
    selection.y = body.group.position.y + 1;
    selection.z = body.group.position.z;
  } else if (selection.kind === 'bird' || selection.kind === 'beast') {
    const mesh = selection.kind === 'bird' ? world.creatures.birds : world.creatures.beasts;
    const index = Number(selection.id.slice(selection.kind.length + 1));
    if (Number.isFinite(index) && index >= 0 && index < mesh.count) {
      const p = instancePoint(mesh, index);
      selection.x = p.x;
      selection.y = p.y;
      selection.z = p.z;
    }
  }
  selectionRing.position.set(selection.x, terrainHeight(selection.x, selection.z) + 0.07, selection.z);
  selectionRing.rotation.z += 0.004;
}

function useClicked(sel: Selection): boolean {
  if (Math.hypot(player.x - sel.x, player.z - sel.z) > CLICK_USE) return false;
  if (sel.kind === 'chest') {
    const chest = world.chests.find((c) => c.id === sel.id);
    if (!chest) return false;
    openChest(chest);
    return true;
  }
  if (sel.kind === 'prop') {
    const prop = world.props.find((item) => item.id === sel.id);
    if (!prop) return false;
    useProp(prop);
    return true;
  }
  return false;
}

function swing(): void {
  if (!visual) return;
  if (selection) player.yaw = Math.atan2(selection.x - player.x, selection.z - player.z);
  visual.attack();
  snapAttack = true;
  audio.unlock();
  emitSfx(`attack_${selected}` as SfxId, player.x, player.y + 1.1, player.z);
  const target = npcs?.strikeTarget(player.x, player.z, player.yaw);
  if (!target) return;
  applyNpcHit(target.state.id, 12, true);
  if (net.role === 'member') net.sendNpcHit(target.state.id, 12);
}

function npcPoses() {
  return (npcs?.snapshot() ?? []).map((npc) => ({
    id: npc.id,
    x: npc.x,
    z: npc.z,
    yaw: npc.yaw,
    hp: npc.hp,
    anim: npc.anim,
    alive: npc.alive,
    aggro: npc.aggro,
  }));
}

function applyNpcHit(id: string, amount: number, local: boolean): void {
  if (!npcs) return;
  const before = npcs.brains.find((brain) => brain.state.id === id);
  const kind = before?.state.kind;
  const wasAlive = before?.state.alive;
  const after = npcs.hit(id, amount);
  if (!after) return;
  if (local) net.sendNpcHit(id, amount);
  if (wasAlive && !after.alive && local) {
    if (kind === 'skitter') pack.add(BLOCK.SAND, 1);
    if (kind === 'thornback') pack.add(BLOCK.COBBLE, 2);
    if (kind === 'vessa') {
      quest.noteRival();
      showToast('Vessa yields the ruins.');
    }
    if (kind === 'warden') {
      quest.noteWarden();
      pack.add(BLOCK.REDSTONE, 4);
      showToast('The Cairn Warden falls. Red rock spills from the cairn.');
    }
    pack.save();
    renderQuest();
  }
}

function renderQuest(): void {
  const view = quest.view();
  questTitle.textContent = view.title;
  questDetail.textContent = view.detail;
  vitalsFill.style.width = `${Math.max(0, playerHp)}%`;
}

function openTalk(who: 'oren' | 'sella' | 'vessa'): void {
  talkWho = who;
  talkEl.hidden = false;
  talkTrade.hidden = who !== 'sella';
  talkName.textContent = who === 'oren' ? NPC_LABEL.oren : who === 'sella' ? NPC_LABEL.sella : NPC_LABEL.vessa;
  if (who === 'vessa') {
    if (quest.step === 'rival' || quest.step === 'warden' || quest.step === 'done') {
      talkLine.textContent = 'The ruins are mine to hold. Draw, walker.';
      npcs?.setAggro('vessa', true);
    } else {
      talkLine.textContent = 'Come back when Oren sends you. Until then the stones stay shut.';
    }
    return;
  }
  talkLine.textContent = quest.talk(who, pack);
  pack.save();
  renderQuest();
}

function closeTalk(): void {
  talkWho = null;
  talkEl.hidden = true;
}

function hurtPlayer(amount: number): void {
  if (hurtCool > 0 || amount <= 0 || player.creative) return;
  hurtCool = 0.7;
  playerHp = Math.max(0, playerHp - amount);
  visual?.playClip('hit');
  renderQuest();
  if (playerHp > 0) return;
  playerHp = 100;
  const seat = lobbySpawn(0);
  player.x = seat.x;
  player.z = seat.z;
  player.y = voxels.groundHeight(player.x, player.z);
  showToast('The savanna puts you back at the crossing.');
  renderQuest();
}

function applyDay(dt: number): void {
  if (dayFrozen == null) dayClock += dt;
  const phase = dayFrozen ?? dayPhase(dayClock);
  const day = daylight(phase);
  const night = nightAmount(phase);
  const angle = phase * Math.PI * 2;
  sun.position.set(player.x + Math.cos(angle) * 48, player.y + 8 + day * 36, player.z + Math.sin(angle) * 28);
  sun.intensity = 0.18 + day * (2.1 + 1.05 * world.sunDapple);
  sun.color.setRGB(1, 0.78 + day * 0.14, 0.55 + day * 0.2);
  hemi.intensity = 0.22 + day * 0.62;
  ambient.intensity = 0.08 + day * 0.1;
  const fog = scene.fog as THREE.Fog;
  fog.color.setRGB(0.18 + day * 0.7, 0.16 + day * 0.48, 0.22 + day * 0.2);
  fog.near = 40 + day * 15;
  renderer.toneMappingExposure = 0.62 + day * 0.42 + 0.08 * world.sunDapple;
  world.setNight(night);
  document.body.classList.toggle('night', night > 0.55);
}

function tickNpcs(dt: number): void {
  if (!npcs || !started) return;
  hurtCool = Math.max(0, hurtCool - dt);
  if (quest.step === 'rival' || quest.rivalDown) npcs.setAggro('vessa', quest.step === 'rival');
  const shard = npcs.pickup(player.x, player.z);
  if (shard >= 0) {
    quest.noteShard();
    showToast(`Sunstone shard ${quest.shards}/3.`);
    renderQuest();
  }
  if (net.role === 'member') {
    npcs.follow(dt);
    const vessa = npcs.brains.find((brain) => brain.state.id === 'vessa');
    const warden = npcs.brains.find((brain) => brain.state.id === 'warden');
    if (vessa && !vessa.state.alive && !quest.rivalDown) {
      quest.noteRival();
      renderQuest();
    }
    if (warden && !warden.state.alive && !quest.wardenDown) {
      quest.noteWarden();
      renderQuest();
    }
  } else {
    const hurt = npcs.update(dt, performance.now() / 1000, player, !menuOpen && talkEl.hidden);
    if (hurt > 0) hurtPlayer(hurt);
    npcSend += dt;
    if (npcSend >= 0.12 && net.role === 'host') {
      npcSend = 0;
      net.sendNpcs(npcPoses());
    }
  }
}

function nearestUse(): { name: string; use: () => void } | null {
  let best: { name: string; d: number; use: () => void } | null = null;
  const consider = (x: number, z: number, name: string, use: () => void) => {
    const d = Math.hypot(player.x - x, player.z - z);
    if (d <= 2.5 && (!best || d < best.d)) best = { name, d, use };
  };
  for (const chest of world.chests) {
    consider(chest.x, chest.z, chest.name, () => openChest(chest));
  }
  for (const prop of world.props) {
    consider(prop.x, prop.z, prop.name, () => useProp(prop));
  }
  const talker = npcs?.nearestTalk(player.x, player.z);
  if (talker) {
    const who = talker.state.kind;
    if (who === 'oren' || who === 'sella' || who === 'vessa') {
      consider(talker.state.x, talker.state.z, NPC_LABEL[who], () => openTalk(who));
    }
  }
  return best;
}

function openChest(chest: ChestState): void {
  if (!chest.open) {
    chest.open = true;
    emitSfx('interact_chest', chest.x, terrainHeight(chest.x, chest.z) + 0.4, chest.z);
    showToast(`${chest.name} creaks open. Inside: a coil of dried sinew.`);
  } else {
    showToast(`${chest.name} is already open.`);
  }
}

function useProp(prop: PropState): void {
  prop.pulse = 1;
  if (prop.kind === 'drum') {
    emitSfx('interact_drum', prop.x, terrainHeight(prop.x, prop.z) + 0.4, prop.z);
    showToast('The hide drum answers with a dry thud.');
  } else if (prop.kind === 'banner') {
    emitSfx('interact_banner', prop.x, terrainHeight(prop.x, prop.z) + 1.4, prop.z);
    showToast('The camp banner snaps in the hot wind.');
  } else if (prop.kind === 'pot') {
    emitSfx('interact_drum', prop.x, terrainHeight(prop.x, prop.z) + 0.4, prop.z);
    showToast('The cook-pot rings. Thorn pepper and smoke.');
  } else if (prop.kind === 'brazier') {
    const first = !prop.lit;
    prop.lit = true;
    prop.pulse = 1;
    emitSfx('interact_drum', prop.x, terrainHeight(prop.x, prop.z) + 0.6, prop.z);
    showToast(first ? 'The signal brazier catches.' : 'The signal brazier flares. Smoke climbs off the red rock.');
  } else if (prop.kind === 'chime') {
    audio.chime();
    showToast('The sunstone chime answers with a long, dry note.');
  } else {
    emitSfx('interact_water', prop.x, terrainHeight(prop.x, prop.z) + 0.4, prop.z);
    showToast('You drink. The water is warm and mineral.');
  }
}

function showToast(text: string): void {
  toastEl.hidden = false;
  toastEl.textContent = text;
  toastTimer = 2.6;
}

function updatePrompt(): void {
  const near = nearestUse();
  promptText = near ? `F  ${near.name}` : null;
  promptEl.hidden = !promptText;
  promptEl.textContent = promptText ?? '';
  document.getElementById('btn-use')?.classList.toggle('ready', !!near);
}

const lookDir = new THREE.Vector3();
const eye = new THREE.Vector3();
let voxelHit: VoxelHit | null = null;
let breakState: { key: string; x: number; y: number; z: number; id: number; progress: number; need: number } | null = null;
let lastPlace = 0;
let lastSpaceTap = 0;
let invOpen = false;
let touchDig = false;

function aimHit(): VoxelHit | null {
  eye.set(player.x, player.y + 1.45, player.z);
  camera.getWorldDirection(lookDir);
  return voxels.raycast(eye, lookDir, 6);
}

function breakBlock(hit: VoxelHit): void {
  if (!voxels.setBlock(hit.x, hit.y, hit.z, BLOCK.AIR)) return;
  const drop = BLOCK_INFO[hit.blockId]?.drop ?? BLOCK.AIR;
  if (!player.creative && drop !== BLOCK.AIR) pack.add(drop, 1);
  pack.save();
  net.sendBlock(hit.x, hit.y, hit.z, BLOCK.AIR);
  audio.playSpatial('interact_drum', { x: hit.x + 0.5, y: hit.y + 0.5, z: hit.z + 0.5 }, 0.55);
}

function placeBlock(): void {
  const now = performance.now();
  if (now - lastPlace < 110) return;
  lastPlace = now;
  const hit = voxelHit ?? aimHit();
  if (!hit) return;
  if (hit.blockId === BLOCK.CRAFTING_TABLE) {
    pack.tableOpen = true;
    invOpen = true;
    renderPack();
    return;
  }
  const id = pack.selectedBlock();
  if (!player.creative && pack.count(id) <= 0) {
    showToast('No blocks left in that slot.');
    return;
  }
  const px = hit.placeX;
  const py = hit.placeY;
  const pz = hit.placeZ;
  if (voxels.collides(player.x, player.y, player.z, 0.4, 1.6)
    && px === Math.floor(player.x) && pz === Math.floor(player.z)
    && py >= Math.floor(player.y) && py <= Math.floor(player.y + 1.6)) {
    return;
  }
  if (Math.hypot(px + 0.5 - player.x, pz + 0.5 - player.z) < 0.7 && py >= Math.floor(player.y) && py <= Math.floor(player.y + 1.5)) return;
  const existing = voxels.getBlock(px, py, pz);
  if (existing !== BLOCK.AIR) return;
  if (!voxels.setBlock(px, py, pz, id)) return;
  if (!player.creative) pack.remove(id, 1);
  pack.save();
  net.sendBlock(px, py, pz, id);
  audio.playSpatial('land', { x: px + 0.5, y: py + 0.5, z: pz + 0.5 }, 0.45);
  renderPack();
}

function updateVoxels(dt: number): void {
  voxelHit = aimHit();
  const digging = (input.lmb || touchDig) && !!voxelHit;
  if (!digging) {
    breakState = null;
    voxels.setHighlight(voxelHit, 0);
  } else if (voxelHit) {
    const key = `${voxelHit.x},${voxelHit.y},${voxelHit.z}`;
    if (!breakState || breakState.key !== key) {
      const hard = BLOCK_INFO[voxelHit.blockId]?.hardness ?? 0.5;
      breakState = {
        key,
        x: voxelHit.x,
        y: voxelHit.y,
        z: voxelHit.z,
        id: voxelHit.blockId,
        progress: 0,
        need: player.creative ? 0.05 : Math.max(0.12, hard * 0.35),
      };
    }
    breakState.progress += dt;
    voxels.setHighlight(voxelHit, breakState.progress / breakState.need);
    if (breakState.progress >= breakState.need) {
      breakBlock({ ...voxelHit, x: breakState.x, y: breakState.y, z: breakState.z, blockId: breakState.id });
      breakState = null;
      renderPack();
    }
  }
  if (input.rmb && !inventoryOpen()) {
    // Hold-to-place is handled on the click edge in onAct; keep the flag from swinging.
  }
  renderPack();
}

function inventoryOpen(): boolean {
  return invOpen;
}

function renderPack(): void {
  const bar = document.getElementById('hotbar');
  if (bar) {
    if (!bar.childElementCount) {
      HOTBAR_DEFAULTS.forEach((_id, i) => {
        const slot = document.createElement('button');
        slot.type = 'button';
        slot.className = 'hotbar-slot';
        slot.dataset.slot = String(i);
        slot.innerHTML = `<span class="slot-index">${i + 1}</span><span class="slot-name"></span><span class="slot-count"></span>`;
        slot.addEventListener('click', () => {
          pack.selected = i;
          pack.save();
          renderPack();
        });
        bar.appendChild(slot);
      });
    }
    [...bar.children].forEach((node, i) => {
      const id = HOTBAR_DEFAULTS[i];
      const el = node as HTMLElement;
      el.classList.toggle('selected', i === pack.selected);
      const name = el.querySelector('.slot-name');
      const count = el.querySelector('.slot-count');
      if (name) name.textContent = BLOCK_INFO[id].name;
      if (count) count.textContent = player.creative ? '∞' : String(pack.count(id));
    });
  }
  const inv = document.getElementById('inventory');
  if (inv) inv.hidden = !invOpen;
  const mode = document.getElementById('mode-label');
  if (mode) mode.textContent = `${player.creative ? 'Creative' : 'Survival'}${player.flying ? ' · Fly' : ''}`;
  const grid = document.getElementById('inv-grid');
  if (grid && invOpen) {
    grid.replaceChildren();
    for (const id of HOTBAR_DEFAULTS) {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'inv-cell';
      cell.textContent = `${BLOCK_INFO[id].name} ${player.creative ? '∞' : pack.count(id)}`;
      cell.addEventListener('click', () => {
        const empty = pack.tableOpen ? pack.craft.findIndex((v) => !v) : [0, 1, 3, 4].find((i) => !pack.craft[i]);
        if (empty == null || empty < 0) return;
        if (!player.creative && !pack.remove(id, 1)) return;
        pack.craft[empty] = id;
        renderCraft();
        renderPack();
      });
      grid.appendChild(cell);
    }
    renderCraft();
  }
}

function renderCraft(): void {
  const grid = document.getElementById('craft-grid');
  const result = document.getElementById('craft-result');
  if (!grid) return;
  grid.classList.toggle('table', pack.tableOpen);
  grid.replaceChildren();
  const indexes = pack.tableOpen ? [0, 1, 2, 3, 4, 5, 6, 7, 8] : [0, 1, 3, 4];
  for (const i of indexes) {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'craft-slot';
    const id = pack.craft[i];
    cell.textContent = id ? BLOCK_INFO[id].name : '';
    cell.addEventListener('click', () => {
      if (!id) return;
      pack.add(id, 1);
      pack.craft[i] = 0;
      renderPack();
    });
    grid.appendChild(cell);
  }
  const made = pack.preview();
  if (result) result.textContent = made ? `${BLOCK_INFO[made.out].name} ×${made.count}` : 'Empty';
}

function toggleInventory(force?: boolean): void {
  invOpen = force ?? !invOpen;
  if (!invOpen) pack.tableOpen = false;
  renderPack();
}

function wrapAngle(angle: number): number {
  let x = angle;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

function updatePlayer(dt: number): void {
  const lookDelta = input.consumeLook();
  const zoom = input.consumeZoom();
  if (zoom) camDistGoal = THREE.MathUtils.clamp(camDistGoal + zoom * 0.01, 2.5, 16);
  camDist += (camDistGoal - camDist) * (1 - Math.exp(-8 * dt));
  const yawBefore = player.yaw;
  // Deltas move the goal; the applied yaw/pitch ease after it, so a flick
  // settles instead of snapping and slow drags stay free of pixel jitter.
  camYawGoal -= lookDelta.x * 0.0022 * lookSensitivity;
  pitchGoal = THREE.MathUtils.clamp(pitchGoal + lookDelta.y * 0.002 * lookSensitivity, -1.15, 1.2);
  const lookEase = 1 - Math.exp(-24 * dt);
  camYaw += wrapAngle(camYawGoal - camYaw) * lookEase;
  pitch += (pitchGoal - pitch) * lookEase;

  const axis = input.axis();
  // A/D turn the camera and the body together, at mc4's 2.75 rad/s.
  if (axis.turn !== 0) {
    camYawGoal -= axis.turn * 2.75 * dt;
    camYaw -= axis.turn * 2.75 * dt;
  }
  const stickMag = Math.hypot(input.touchForward, input.touchStrafe);
  const translating = Math.abs(axis.forward) + Math.abs(axis.strafe) > 0.05 || stickMag > 0.2;
  // Look, turning, walking, and strafing all keep the body on the camera heading.
  if (lookDelta.steer || translating || axis.turn !== 0) player.yaw = wrapAngle(camYaw + Math.PI);
  const yawStep = wrapAngle(player.yaw - yawBefore);

  look.set(-Math.sin(camYaw), 0, -Math.cos(camYaw));
  right.crossVectors(look, up).normalize();
  const stickX = look.x * input.touchForward + right.x * input.touchStrafe;
  const stickZ = look.z * input.touchForward + right.z * input.touchStrafe;
  // W/S along the camera, Q/E strafe. A/D turn the heading.
  move.set(
    look.x * axis.forward + right.x * axis.strafe + stickX,
    0,
    look.z * axis.forward + right.z * axis.strafe + stickZ,
  );
  const moving = move.lengthSq() > 1e-4;
  if (moving) move.normalize();
  const lateral = axis.strafe + input.touchStrafe;
  const ahead = axis.forward + input.touchForward;
  const sprint = moving && axis.run && !axis.sneak;
  let gait: ClipName;
  if (!moving && (axis.turn !== 0 || (Math.abs(lookDelta.x) > 0.5 && Math.abs(yawStep) > 0.0015))) {
    gait = (axis.turn < 0 || yawStep > 0) ? 'turn_left' : 'turn_right';
  } else if (moving && Math.abs(lateral) > Math.abs(ahead) + 0.15 && Math.abs(lateral) > 0.35) {
    gait = lateral < 0 ? 'strafe_left' : 'strafe_right';
  } else if (!moving) {
    gait = 'idle';
  } else {
    gait = sprint || stickMag >= 0.48 || Math.hypot(axis.forward, axis.strafe) > 0.2 ? 'run' : 'walk';
  }
  const gaitRate = gait === 'run' ? (sprint ? 1.58 : 1) : 1;
  let speed = gait === 'run' ? (sprint ? 12.4 : 7.5) : gait === 'walk' ? 3.5 : gait === 'strafe_left' || gait === 'strafe_right' ? 4.4 : 0;
  if (axis.sneak && speed > 0) speed *= 0.52;
  travel = gait === 'run' ? 1 : gait === 'walk' || gait === 'strafe_left' || gait === 'strafe_right' ? 0.42 : gait === 'turn_left' || gait === 'turn_right' ? 0.2 : 0;
  const intendedX = player.x + move.x * speed * dt;
  const intendedZ = player.z + move.z * speed * dt;
  let resolved = resolveCollision(intendedX, intendedZ, 0.42);
  if (moving) {
    const rise = terrainHeight(intendedX, intendedZ) - terrainHeight(player.x, player.z);
    const blocked = Math.hypot(resolved.x - intendedX, resolved.z - intendedZ);
    if (rise > 0.04 && rise < 0.65 && blocked > 0.05) {
      const stepX = player.x + move.x * 0.42;
      const stepZ = player.z + move.z * 0.42;
      const stepped = resolveCollision(stepX, stepZ, 0.42);
      if (Math.hypot(stepped.x - stepX, stepped.z - stepZ) < 0.08) resolved = stepped;
    }
  }
  player.x = resolved.x;
  player.z = resolved.z;
  if (voxels.collides(player.x, player.y + 0.05, player.z, 0.36, 1.55)) {
    player.x = resolved.x - move.x * speed * dt;
    player.z = resolved.z - move.z * speed * dt;
  }

  voxels.follow(player.x, player.z);
  world.voxelFocus.set(player.x, 0, player.z);
  const ground = voxels.groundHeight(player.x, player.z);
  const wasGrounded = player.grounded;
  let jumped = false;
  if (player.flying && player.creative) {
    const upFly = input.keys.has('Space') ? 1 : 0;
    const downFly = input.keys.has('KeyX') ? 1 : 0;
    player.vy = (upFly - downFly) * 8.5;
    player.y += player.vy * dt;
    player.grounded = false;
    input.jumpQueued = false;
  } else {
    if (input.jumpQueued && player.grounded) {
      player.y = Math.max(player.y, ground);
      player.vy = 5.4;
      player.grounded = false;
      jumped = true;
    }
    input.jumpQueued = false;
    if (!player.grounded) {
      player.vy -= 18 * dt;
      player.y += player.vy * dt;
      if (player.y <= ground && player.vy <= 0) {
        player.y = ground;
        player.vy = 0;
        player.grounded = true;
      }
    } else {
      const rise = ground - player.y;
      if (rise > 0.02 && rise < 0.7) player.y += Math.min(rise, 6 * dt);
      else player.y = ground;
    }
  }
  const landed = !wasGrounded && player.grounded;

  playerGroup.position.set(player.x, player.y, player.z);
  playerGroup.rotation.y = player.yaw;
  {
    const air = THREE.MathUtils.clamp(player.y - ground, 0, 3);
    playerBlob.position.set(player.x, ground + 0.03, player.z);
    (playerBlob.material as THREE.MeshBasicMaterial).opacity = THREE.MathUtils.clamp(0.46 - air * 0.11, 0.1, 0.46);
    const bs = 1 + air * 0.18;
    playerBlob.scale.set(bs, bs, 1);
  }

  const frame = chaseFrame(camDist);
  camDesired.set(frame.x, frame.y, frame.z);
  const follow = 1 - Math.exp(-10 * dt);
  camera.position.lerp(camDesired, follow);
  // The smoothed position can dip where the desired frame was clamped at a
  // different spot; never let the lens go under the dirt.
  const camFloor = terrainHeight(camera.position.x, camera.position.z) + 0.35;
  if (camera.position.y < camFloor) camera.position.y = camFloor;
  camera.lookAt(frame.ax, frame.ay, frame.az);
  audio.setListener(
    { x: camera.position.x, y: camera.position.y, z: camera.position.z },
    { x: right.x, y: 0, z: right.z },
  );
  if (jumped) emitSfx('jump', player.x, player.y, player.z);
  if (landed) emitSfx('land', player.x, player.y, player.z);

  sun.position.set(player.x - 50, player.y + 30, player.z + 13);
  sun.target.position.set(player.x, player.y + 1, player.z);

  if (visual) {
    if (input.attackQueued) swing();
    input.attackQueued = false;
    visual.updateLocal(dt, gait, gaitRate);
    footfalls(gait);
  } else {
    input.attackQueued = false;
  }

  if (input.interactQueued) {
    const used = nearestUse();
    if (used) used.use();
    else if (player.creative) {
      player.flying = !player.flying;
      showToast(player.flying ? 'Flying' : 'Walking');
    }
    input.interactQueued = false;
  }
  updateVoxels(dt);
  const campDist = Math.hypot(player.x - CAMP.x, player.z - CAMP.z);
  audio.setCamp(1 - smoothstep(CAMP.radius * 0.35, CAMP.radius, campDist));
  refreshSelection();
  updatePrompt();
  if (toastTimer > 0) {
    toastTimer -= dt;
    if (toastTimer <= 0) toastEl.hidden = true;
  }
  world.update(performance.now() / 1000, dt, playerGroup.position);
  tickNpcs(dt);
  applyDay(dt);
  world.dust.position.set(0, 0, 0);
}

/** A swing that finishes before the next 15 Hz snapshot still has to be seen. */
let snapAttack = false;

function sendSnapshot(): void {
  if (!visual || net.role === 'solo') return;
  const attacking = visual.attacking || snapAttack;
  snapAttack = false;
  const anim: ClipName = attacking ? 'attack' : visual.locomotion;
  const action = visual.actions[anim] ?? visual.actions.idle;
  const snap: Snapshot = {
    id: net.myId,
    characterId: selected,
    name: displayName,
    position: [player.x, player.y, player.z],
    yaw: player.yaw,
    anim,
    animTime: action.time,
    attacking,
  };
  net.sendSnap(snap);
}

function updateRoomLabel(): void {
  const code = connectedRoom;
  if (!code || net.role === 'solo') {
    roomLabel.textContent = 'Solo';
    return;
  }
  if (roomFull) {
    roomLabel.textContent = `${code} · full`;
    if (menuOpen) roomCodeEl.textContent = `${code} · full`;
    return;
  }
  const count = Math.max(1, net.occupants);
  const label = `${code} · ${count}/${ROOM_CAPACITY}`;
  roomLabel.textContent = label;
  if (menuOpen) roomCodeEl.textContent = label;
}

const regionEl = document.getElementById('region') as HTMLDivElement;
const regionNameEl = document.getElementById('region-name') as HTMLHeadingElement;
let regionShown = '';
let regionLeft = true;

function showRegion(name: string): void {
  regionNameEl.textContent = name;
  regionEl.hidden = false;
  regionEl.classList.remove('show');
  void regionEl.offsetWidth;
  regionEl.classList.add('show');
}

function updateRegion(): void {
  const zone = dominantZone(player.x, player.z);
  if (!zone || zone.weight < 0.28) {
    if (regionShown) regionLeft = true;
    return;
  }
  if (zone.weight >= 0.58 && (zone.id !== regionShown || regionLeft)) {
    regionShown = zone.id;
    regionLeft = false;
    showRegion(zone.name);
  }
}

function drawMap(): void {
  const ctx = mapEl.getContext('2d');
  if (!ctx) return;
  const s = mapEl.width;
  ctx.clearRect(0, 0, s, s);
  ctx.fillStyle = '#5c3828';
  ctx.fillRect(0, 0, s, s);
  const to = (x: number, z: number) => ({
    x: ((x + 200) / 400) * s,
    y: ((z + 200) / 400) * s,
  });
  ctx.fillStyle = 'rgba(160, 64, 48, 0.85)';
  for (const mesa of MESAS) {
    const a = to(mesa.minX, mesa.minZ);
    const b = to(mesa.maxX, mesa.maxZ);
    ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
  }
  const plateauA = to(OVERLOOK_PLATEAU.minX, OVERLOOK_PLATEAU.minZ);
  const plateauB = to(OVERLOOK_PLATEAU.maxX, OVERLOOK_PLATEAU.maxZ);
  ctx.fillStyle = 'rgba(210, 120, 78, 0.95)';
  ctx.fillRect(plateauA.x, plateauA.y, plateauB.x - plateauA.x, plateauB.y - plateauA.y);
  ctx.strokeStyle = 'rgba(120, 150, 130, 0.85)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i <= 28; i++) {
    const z = 64 + i * 4.6;
    const x = Math.sin(z * 0.02) * 20 + 6;
    const p = to(x, z);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();
  const hole = to(HOLE.x, HOLE.z);
  ctx.fillStyle = '#7f9a78';
  ctx.beginPath();
  ctx.arc(hole.x, hole.y, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(214, 176, 122, 0.9)';
  ctx.beginPath();
  const b0 = to(OASIS_BRIDGE.x0, OASIS_BRIDGE.z);
  const b1 = to(OASIS_BRIDGE.x1, OASIS_BRIDGE.z);
  ctx.moveTo(b0.x, b0.y);
  ctx.lineTo(b1.x, b1.y);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(214, 176, 122, 0.9)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  const roadV = to(0, -78);
  const roadV2 = to(0, 64);
  ctx.moveTo(roadV.x, roadV.y);
  ctx.lineTo(roadV2.x, roadV2.y);
  const roadH = to(-120, 0);
  const roadH2 = to(96, 0);
  ctx.moveTo(roadH.x, roadH.y);
  ctx.lineTo(roadH2.x, roadH2.y);
  const overlook = ZONES.find((zone) => zone.id === 'overlook')!;
  const rampEnd = to(overlook.x, overlook.z);
  ctx.moveTo(roadV.x, roadV.y);
  ctx.lineTo(rampEnd.x, rampEnd.y);
  ctx.stroke();
  const marks: { id: string; color: string }[] = [
    { id: 'camp', color: '#e07040' },
    { id: 'overlook', color: '#f0c090' },
    { id: 'ruins', color: '#e6d2a4' },
    { id: 'flats', color: '#f4efe4' },
    { id: 'oasis', color: '#8fbf98' },
    { id: 'crossing', color: '#e7c56a' },
  ];
  for (const mark of marks) {
    const zone = ZONES.find((item) => item.id === mark.id)!;
    const p = to(zone.x, zone.z);
    ctx.fillStyle = mark.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, mark.id === 'crossing' ? 2.5 : 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const body of remotes.values()) {
    const p = to(body.group.position.x, body.group.position.z);
    ctx.fillStyle = '#8ec7d6';
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
    ctx.fill();
  }
  const me = to(player.x, player.z);
  ctx.fillStyle = '#f6ecd8';
  ctx.beginPath();
  ctx.arc(me.x, me.y, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f3ead7';
  ctx.font = '12px Georgia';
  ctx.fillText('N', s / 2 - 4, 14);
}

function updateNames(): void {
  const nodes = [...namesEl.querySelectorAll<HTMLDivElement>('.nameplate')];
  const rows: { name: string; speaking: boolean; x: number; y: number; z: number }[] = [];
  if (visual && !menuOpen) {
    rows.push({
      name: displayName,
      speaking: voice.snapshot().speaking,
      x: player.x,
      y: player.y + visual.height + 0.28,
      z: player.z,
    });
    for (const body of remotes.values()) {
      rows.push({
        name: body.name,
        speaking: voice.remoteSpeaking(body.id),
        x: body.group.position.x,
        y: body.group.position.y + body.visual.height + 0.28,
        z: body.group.position.z,
      });
    }
  }
  while (nodes.length < rows.length) {
    const el = document.createElement('div');
    el.className = 'nameplate';
    namesEl.appendChild(el);
    nodes.push(el);
  }
  const { width: w, height: h } = currentViewport();
  nodes.forEach((el, i) => {
    const row = rows[i];
    if (!row) {
      el.hidden = true;
      return;
    }
    const projected = new THREE.Vector3(row.x, row.y, row.z).project(camera);
    if (projected.z > 1) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.textContent = row.name;
    el.classList.toggle('speaking', row.speaking);
    el.style.left = `${(projected.x * 0.5 + 0.5) * w}px`;
    el.style.top = `${(-projected.y * 0.5 + 0.5) * h}px`;
  });
}

function resize(): void {
  const { width: w, height: h } = currentViewport();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
}

function renderPreviews(dt: number): void {
  const now = performance.now();
  const { width: w, height: h } = currentViewport();
  // setViewport/setScissor take CSS pixels. The renderer multiplies by the pixel ratio itself.
  renderer.autoClear = false;
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, w, h);
  renderer.setClearColor(0x000000, 0);
  renderer.clear(true, true, true);
  renderer.setScissorTest(true);
  for (const preview of previews.values()) {
    preview.visual.root.rotation.y += dt * 0.45;
    if (now < preview.holdUntil) preview.visual.mixer.update(dt);
    else preview.visual.updateLocal(dt, 'idle');
    const rect = preview.el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    // Viewport is the full card, including the part that has scrolled off.
    // Scissor is only the on-screen slice, so the portrait stays put in the card.
    const top = Math.max(0, rect.top);
    const bottom = Math.min(h, rect.bottom);
    const left = Math.max(0, rect.left);
    const right = Math.min(w, rect.right);
    if (bottom - top < 2 || right - left < 2) continue;
    const vx = Math.floor(rect.left);
    const vy = Math.floor(h - rect.bottom);
    const vw = Math.max(1, Math.floor(rect.width));
    const vh = Math.max(1, Math.floor(rect.height));
    const sx = Math.floor(left);
    const sy = Math.floor(h - bottom);
    const sw = Math.max(1, Math.floor(right - left));
    const sh = Math.max(1, Math.floor(bottom - top));
    renderer.setViewport(vx, vy, vw, vh);
    renderer.setScissor(sx, sy, sw, sh);
    renderer.setClearColor(0xd7c4a2, 1);
    renderer.clear(true, true, true);
    preview.camera.aspect = rect.width / rect.height;
    preview.camera.updateProjectionMatrix();
    renderer.render(preview.scene, preview.camera);
  }
  renderer.setScissorTest(false);
}

function renderGame(): void {
  renderer.autoClear = true;
  renderer.setScissorTest(false);
  const playSize = currentViewport();
  renderer.setViewport(0, 0, playSize.width, playSize.height);
  renderer.setClearColor(0xd4a15c, 1);
  renderer.render(scene, camera);
  drawCalls = renderer.info.render.calls;
  drawMap();
  updateNames();
}

function syncMic(): void {
  const snap = voice.snapshot();
  micBtn.setAttribute('aria-pressed', snap.state === 'live' ? 'true' : 'false');
  document.getElementById('btn-mic')?.setAttribute('aria-pressed', snap.state === 'live' ? 'true' : 'false');
  micBtn.classList.toggle('speaking', snap.speaking);
  document.getElementById('btn-mic')?.classList.toggle('speaking', snap.speaking);
  micBtn.classList.toggle('denied', snap.state === 'denied' || snap.state === 'missing');
  micLive.hidden = !snap.speaking;
  micNote.hidden = !snap.note;
  micNote.textContent = snap.note ?? '';
}

function openMenu(): void {
  menuOpen = true;
  menuEl.hidden = false;
  hudEl.hidden = true;
  document.body.classList.add('menu-open');
  input.keys.clear();
  if (document.pointerLockElement) document.exitPointerLock();
  updateRoomLabel();
}

function beginPlay(): void {
  displayName = (nameInput.value.trim() || 'Walker 1').slice(0, 24);
  localStorage.setItem(NAME_KEY, displayName);
  nameInput.value = displayName;
  const typed = currentRoom();
  const explicit = typed != null;
  const room = typed ?? publicCode;
  input.jumpQueued = false;
  input.attackQueued = false;
  input.interactQueued = false;
  input.keys.clear();
  if (!started) {
    started = true;
    voxels.follow(player.x, player.z);
    world.voxelFocus.set(player.x, 0, player.z);
    player.y = voxels.groundHeight(player.x, player.z);
    spawnVisual();
    explicitRoom = explicit;
    roomFull = false;
    connectedRoom = room;
    if (explicit) location.hash = `room=${room}`;
    else if (readHash()) history.replaceState(null, '', `${location.pathname}${location.search}`);
    net.start(room, selected, displayName);
    showRoom(room, 1);
  } else {
    if (spawned !== selected) spawnVisual();
    net.setProfile(selected, displayName);
    if (room !== connectedRoom || explicit !== explicitRoom) joinRoom(room, explicit);
  }
  menuOpen = false;
  menuEl.hidden = true;
  hudEl.hidden = false;
  updateRoomLabel();
  audio.unlock();
  document.body.classList.remove('menu-open');
  void lockLandscape();
  if (input.lockEnabled) input.requestLock();
}

function setupPreviews(loaded: Record<CharId, RigTemplate>): void {
  for (const id of CHAR_IDS) {
    const el = document.querySelector<HTMLElement>(`[data-preview="${id}"]`);
    if (!el) continue;
    const previewScene = new THREE.Scene();
    previewScene.add(new THREE.HemisphereLight(0xd5e4f2, 0xe6c48a, 1.15));
    const key = new THREE.DirectionalLight(0xfff6e8, 2.7);
    key.position.set(2.2, 3.4, 2.6);
    previewScene.add(key);
    const fill = new THREE.DirectionalLight(0xb7c8dc, 0.85);
    fill.position.set(-2.4, 1.8, -1.2);
    previewScene.add(fill);
    const body = new CharacterVisual(loaded[id]);
    previewScene.add(body.root);
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(1.3, 20),
      new THREE.MeshStandardMaterial({ color: 0xd7c4a4, roughness: 1 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = 0.001;
    previewScene.add(ground);
    const previewCamera = new THREE.PerspectiveCamera(30, 1, 0.1, 40);
    // Frame the body, not a spear or cloak that stretches the bounding box.
    const bodyHeight = THREE.MathUtils.clamp(body.height, 1.15, 2.2);
    const lookY = bodyHeight * 0.5;
    const fit = bodyHeight / (2 * Math.tan(THREE.MathUtils.degToRad(15)));
    const dist = fit * 1.22;
    previewCamera.position.set(dist * 0.42, lookY + bodyHeight * 0.06, dist);
    previewCamera.lookAt(0, lookY, 0);
    previews.set(id, { id, el, scene: previewScene, camera: previewCamera, visual: body, holdUntil: 0 });
  }
}

function project(x: number, y: number, z: number): { x: number; y: number; z: number } {
  const v = new THREE.Vector3(x, y, z).project(camera);
  return { x: v.x, y: v.y, z: v.z };
}

const debug = {
  get ready() { return !!rigs; },
  get mode() { return menuOpen ? 'menu' : 'play'; },
  get drawCalls() { return drawCalls; },
  position: () => ({ x: player.x, y: player.y, z: player.z }),
  project,
  projectPlayer: () => project(player.x, player.y + 1, player.z),
  get camYaw() { return camYaw; },
  setCamYaw: (yaw: number) => { camYaw = yaw; camYawGoal = yaw; },
  get facing() { return player.yaw; },
  get bodyYaw() { return playerGroup.rotation.y; },
  setFacing: (yaw: number) => { player.yaw = yaw; },
  motions: () => [...previews.values()].map((p) => ({
    id: p.id,
    clips: Object.keys(p.visual.actions),
  })),
  get camDist() { return camDist; },
  get target() {
    return selection ? { kind: selection.kind, id: selection.id, name: selection.name } : null;
  },
  pick: (x: number, y: number) => {
    const found = rayPick(x, y);
    return found ? { kind: found.kind, id: found.id, name: found.name, x: found.x, z: found.z } : null;
  },
  setPitch: (value: number) => { pitch = THREE.MathUtils.clamp(value, -1.15, 1.2); pitchGoal = pitch; },
  get pitch() { return pitch; },
  get anim() { return visual?.current ?? 'idle'; },
  get attacking() { return visual?.attacking ?? false; },
  clipTime: () => (visual ? visual.actions[visual.current]?.time ?? 0 : 0),
  get prompt() { return promptText; },
  chests: () => world.chests.map((c) => ({ name: c.name, open: c.open, x: c.x, z: c.z })),
  audio: () => ({
    running: audio.running,
    musicGain: audio.musicGain,
    sfxGain: audio.sfxGain,
    muted: audio.muted,
    footsteps: audio.footsteps,
    loaded: audio.loadedIds.slice(),
    ambience: audio.ambienceIds.slice(),
    soundtrack: audio.soundtrack,
    musicDuration: audio.musicDuration,
    scorePlaying: audio.scorePlaying,
    mood: audio.mood,
    phrase: audio.phrase,
    blend: audio.blend,
  }),
  touch: () => ({
    forward: input.touchForward,
    strafe: input.touchStrafe,
    sprint: input.stickSprint,
    coarse: input.coarse,
  }),
  zone: () => dominantZone(player.x, player.z),
  zoneWeights: () => zoneWeights(player.x, player.z),
  computeSpatialParams,
  sfxReceived: () => sfxReceived.map((event) => ({ ...event })),
  players: () => [
    { id: net.myId, name: displayName, x: player.x, z: player.z, anim: visual?.current ?? 'idle', remote: false },
    ...[...remotes.values()].map((body) => ({
      id: body.id,
      name: body.name,
      x: body.group.position.x,
      z: body.group.position.z,
      anim: body.visual?.current ?? 'idle',
      remote: true,
    })),
  ],
  get room() { return connectedRoom; },
  get netRole() { return net.role; },
  get occupants() { return net.occupants; },
  voice: () => voice.snapshot(),
  toggleMic: () => voice.toggle().then(() => syncMic()),
  animState: () => {
    const clip = visual?.current ?? 'idle';
    const action = visual?.actions[clip];
    return {
      clip,
      weight: action?.getEffectiveWeight() ?? 0,
      time: action?.time ?? 0,
      timeScale: action?.getEffectiveTimeScale() ?? 1,
      duration: action?.getClip().duration ?? 0,
      locomotion: visual?.locomotion ?? 'idle',
    };
  },
  poseSample: () => visual?.poseSample() ?? [],
  setShotOffset: (offset: number) => { shotOffset = offset; },
  setCamDist: (dist: number) => { camDist = dist; camDistGoal = dist; },
  switchCharacter: (id: CharId) => {
    selectCharacter(id);
    spawnVisual();
    net.setProfile(id, displayName);
  },
  receiveFull: (room?: string) => net.receiveFull(room || connectedRoom || FIRST_PUBLIC_ROOM),
  rollPublicRoom: (room: string, explicit: boolean) => clientRoomAfterFull(room, explicit, ROOM_CAPACITY),
  leave: () => { net.stop(); },
  preview: () => [...previews.values()].map((p) => ({
    id: p.id,
    clip: p.visual.current,
    time: p.visual.actions[p.visual.current].time,
  })),
  previewPlay: (id: CharId, clip: ClipName) => {
    const preview = previews.get(id);
    if (!preview) return;
    preview.holdUntil = performance.now() + 1600;
    preview.visual.playClip(clip);
  },
  selectCharacter,
  teleport: (x: number, z: number, yaw = 0) => {
    player.x = x;
    player.z = z;
    player.y = voxels.groundHeight(x, z);
    player.grounded = true;
    player.vy = 0;
    camYaw = yaw;
    camYawGoal = yaw;
    const lookX = -Math.sin(yaw);
    const lookZ = -Math.cos(yaw);
    player.yaw = Math.atan2(lookX, lookZ);
    snapChase();
  },
  get characterId() { return selected; },
  clips: (id: CharId) => rigs?.[id].clips.map((c) => c.name) ?? [],
  voxel: () => voxelHit,
  digOnce: () => {
    const hit = aimHit();
    if (!hit) return null;
    breakBlock(hit);
    return { x: hit.x, y: hit.y, z: hit.z, id: voxels.getBlock(hit.x, hit.y, hit.z) };
  },
  blockAt: (x: number, y: number, z: number) => voxels.getBlock(x, y, z),
  groundAt: (x: number, z: number) => voxels.groundHeight(x, z),
  npcs: () => npcs?.snapshot() ?? [],
  quest: () => quest.view(),
  hp: () => playerHp,
  day: () => dayFrozen ?? dayPhase(dayClock),
  setDay: (phase: number | null) => { dayFrozen = phase; },
  talk: (who: 'oren' | 'sella' | 'vessa') => openTalk(who),
  closeTalk,
  strikeNpc: (id: string, amount = 12) => applyNpcHit(id, amount, true),
};
(window as unknown as { __DRYREACH__: typeof debug }).__DRYREACH__ = debug;

input.shouldCaptureLock = () => started && !menuOpen && input.lockEnabled && !input.locked;
input.onLockChange = (locked) => {
  document.body.classList.toggle('locked', locked);
  // Esc (or the browser) dropping the lock mid-play lands back in the menu.
  if (!locked && started && !menuOpen) openMenu();
};

input.onSelect = (x, y) => {
  if (menuOpen || inventoryOpen()) return;
  if (aimHit()) return;
  showSelection(rayPick(x, y));
};
input.onAct = (x, y) => {
  if (menuOpen || !visual || inventoryOpen()) return;
  if (aimHit()) {
    placeBlock();
    return;
  }
  const hit = rayPick(x, y);
  if (hit && useClicked(hit)) return;
  swing();
};

document.querySelectorAll<HTMLButtonElement>('.card').forEach((card) => {
  card.addEventListener('click', () => {
    const id = card.dataset.char as CharId;
    if (CHAR_IDS.includes(id)) selectCharacter(id);
  });
});

document.getElementById('create')?.addEventListener('click', () => {
  const code = makeCode();
  explicitRoom = true;
  roomFull = false;
  codeInput.value = code;
  location.hash = `room=${code}`;
  showRoom(code);
});
document.getElementById('join')?.addEventListener('click', () => {
  const code = codeInput.value.trim().toUpperCase();
  if (!/^[A-Z0-9]{4}$/.test(code)) {
    bootStatus.textContent = 'Room codes are 4 letters.';
    return;
  }
  explicitRoom = true;
  roomFull = false;
  codeInput.value = code;
  location.hash = `room=${code}`;
  showRoom(code);
  bootStatus.textContent = `Joining ${code}. Pick a body, then enter the grass.`;
});
nameInput.addEventListener('change', () => {
  const next = nameInput.value.trim() || 'Walker 1';
  localStorage.setItem(NAME_KEY, next);
});
enterBtn.addEventListener('click', () => {
  beginPlay();
});
function syncMute(): void {
  muteBtn.setAttribute('aria-pressed', audio.muted ? 'true' : 'false');
  muteBtn.textContent = audio.muted ? '♪' : '♫';
  const touchMute = document.getElementById('btn-mute');
  touchMute?.setAttribute('aria-pressed', audio.muted ? 'true' : 'false');
  if (touchMute) touchMute.textContent = audio.muted ? '♪' : '♫';
}

const scoreModeBtn = document.getElementById('score-mode') as HTMLButtonElement;
function syncScoreMode(): void {
  const mode = audio.soundtrack;
  scoreModeBtn.textContent = mode === 'live' ? 'Live' : 'Track';
  scoreModeBtn.setAttribute('aria-pressed', mode === 'track' ? 'true' : 'false');
}
scoreModeBtn.addEventListener('click', () => {
  audio.unlock();
  audio.toggleMusicMode();
  syncScoreMode();
});

muteBtn.addEventListener('click', () => {
  audio.unlock();
  audio.toggleMute();
  syncMute();
});
micBtn.addEventListener('click', () => {
  void voice.toggle().then(() => syncMic()).catch(() => syncMic());
});
document.getElementById('btn-mic')?.addEventListener('click', () => {
  void voice.toggle().then(() => syncMic()).catch(() => syncMic());
});
document.getElementById('btn-menu')?.addEventListener('click', () => {
  if (started && !menuOpen) openMenu();
});
document.getElementById('btn-run')?.addEventListener('click', () => {
  const on = input.toggleRun();
  document.getElementById('btn-run')?.setAttribute('aria-pressed', on ? 'true' : 'false');
});
document.getElementById('btn-mute')?.addEventListener('click', () => {
  audio.unlock();
  audio.toggleMute();
  syncMute();
});
window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape' && started && !menuOpen) {
    e.preventDefault();
    if (!talkEl.hidden) closeTalk();
    else if (selection) showSelection(null);
    else openMenu();
    return;
  }
  if (e.target instanceof HTMLInputElement) return;
  if (e.code === 'KeyV' && !e.repeat) {
    void voice.toggle().then(() => syncMic()).catch(() => syncMic());
  }
  if (e.code === 'KeyM' && !e.repeat) {
    audio.unlock();
    audio.toggleMute();
    syncMute();
  }
  if (!started || menuOpen) return;
  if (/^Digit[1-9]$/.test(e.code) || /^Numpad[1-9]$/.test(e.code)) {
    const n = Number.parseInt(e.code.replace(/\D/g, ''), 10);
    pack.selected = n - 1;
    pack.save();
    renderPack();
  }
  if (e.code === 'KeyI' && !e.repeat) toggleInventory();
  if (e.code === 'KeyG' && !e.repeat) {
    player.creative = !player.creative;
    player.flying = player.creative;
    showToast(player.creative ? 'Creative. Double-tap Space or F to fly.' : 'Survival.');
    renderPack();
  }
  if (e.code === 'Space' && !e.repeat && player.creative) {
    const now = performance.now();
    if (now - lastSpaceTap < 280) player.flying = !player.flying;
    lastSpaceTap = now;
  }
});
document.getElementById('craft-btn')?.addEventListener('click', () => {
  if (pack.craftOnce(player.creative)) showToast('Crafted.');
  renderPack();
});
document.getElementById('btn-dig')?.addEventListener('touchstart', (e) => {
  touchDig = true;
  e.preventDefault();
}, { passive: false });
document.getElementById('btn-dig')?.addEventListener('touchend', () => { touchDig = false; });
document.getElementById('btn-dig')?.addEventListener('touchcancel', () => { touchDig = false; });
document.getElementById('btn-dig')?.addEventListener('mousedown', () => { touchDig = true; });
document.getElementById('btn-dig')?.addEventListener('mouseup', () => { touchDig = false; });
document.getElementById('btn-place')?.addEventListener('touchstart', (e) => {
  placeBlock();
  e.preventDefault();
}, { passive: false });
document.getElementById('btn-place')?.addEventListener('click', () => placeBlock());
document.getElementById('btn-inv')?.addEventListener('click', () => toggleInventory());
canvas.addEventListener('touchmove', (e) => {
  if (!document.body.classList.contains('menu-open')) e.preventDefault();
}, { passive: false });
window.addEventListener('gesturestart', (e: Event) => e.preventDefault());
window.addEventListener('gesturechange', (e: Event) => e.preventDefault());

const hashed = readHash();
if (hashed) {
  explicitRoom = true;
  codeInput.value = hashed;
  showRoom(hashed);
} else {
  explicitRoom = false;
  showRoom(publicCode);
}
document.body.classList.toggle('touch', input.coarse);
document.body.classList.add('menu-open');
if (input.coarse) {
  const hint = document.querySelector('.hint');
  if (hint) hint.textContent = 'Hold the phone sideways · left thumb moves · right thumb looks · Dig / Place / Pack · pinch zooms';
}
window.addEventListener('beforeunload', () => net.stop());

let last = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  resize();
  if (rigs && started) {
    if (!menuOpen) updatePlayer(dt);
    updateRemotes();
    const heard = new Map<string, { x: number; y: number; z: number }>();
    for (const body of remotes.values()) {
      heard.set(body.id, {
        x: body.group.position.x,
        y: body.group.position.y + body.visual.height * 0.7,
        z: body.group.position.z,
      });
    }
    audio.updateVoices(heard);
    syncMic();
    const elevation = Math.max(0, Math.min(1, (player.y - 0.3) / 14));
    audio.setScene(zoneWeights(player.x, player.z), elevation, menuOpen ? 0 : travel);
    audio.tick(dt);
    if (!menuOpen) updateRegion();
    sendAcc += dt;
    if (sendAcc >= 1 / 15) {
      sendAcc = 0;
      sendSnapshot();
    }
    updateRoomLabel();
  }
  if (!rigs || menuOpen) renderPreviews(dt);
  else renderGame();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

Promise.all([loadRigs(), loadNpcRigs()]).then(([loaded, npcLoaded]) => {
  rigs = loaded;
  npcs = new NpcField(npcLoaded);
  scene.add(npcs.group);
  setupPreviews(loaded);
  renderQuest();
  enterBtn.disabled = false;
  bootStatus.textContent = explicitRoom
    ? 'Four bodies are ready.'
    : `Four bodies are ready. Enter the grass to join ${publicCode}.`;
}).catch((err: unknown) => {
  bootStatus.textContent = 'A body failed to arrive.';
  console.error(err);
});

document.getElementById('talk-close')?.addEventListener('click', () => closeTalk());
document.getElementById('talk-trade')?.addEventListener('click', () => {
  if (talkWho !== 'sella') return;
  talkLine.textContent = quest.talk('sella', pack);
  pack.save();
  renderQuest();
});
