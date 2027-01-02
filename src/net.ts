import Peer, { type DataConnection } from 'peerjs';
import type { CharId, ClipName } from './actors';
import { ROOM_CAPACITY, hostAcceptsJoin } from './rooms';

/** Public PeerJS broker. Host id is deterministic from the room code. */
const BROKER = {
  host: '0.peerjs.com',
  port: 443,
  path: '/',
  secure: true,
  debug: 0,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ],
  },
} as const;

export interface Snapshot {
  id: string;
  characterId: CharId;
  name: string;
  position: [number, number, number];
  yaw: number;
  anim: ClipName;
  animTime: number;
  attacking: boolean;
}

interface Hello {
  t: 'hello';
  id: string;
  characterId: CharId;
  name: string;
}
interface Roster {
  t: 'roster';
  members: { id: string; characterId: CharId; name: string }[];
}
interface SnapMsg {
  t: 'snap';
  s: Snapshot;
}
interface Bye {
  t: 'bye';
  id: string;
}
interface Full {
  t: 'full';
  room: string;
  count: number;
  capacity: number;
}
interface Census {
  t: 'census';
  room: string;
  count: number;
  capacity: number;
}
export interface SfxEvent {
  type: 'sfx';
  sfxId: string;
  x: number;
  y: number;
  z: number;
  characterId: CharId;
  seq: number;
  from: string;
}
interface SfxMsg extends SfxEvent {
  t: 'sfx';
}
export interface BlockEdit {
  t: 'block';
  x: number;
  y: number;
  z: number;
  id: number;
  from: string;
}
export interface NpcPose {
  id: string;
  x: number;
  z: number;
  yaw: number;
  hp: number;
  anim: 'idle' | 'walk' | 'run' | 'attack' | 'hit';
  alive: boolean;
  aggro: boolean;
}
export interface NpcSync {
  t: 'npcs';
  list: NpcPose[];
  from: string;
}
export interface NpcHit {
  t: 'npchit';
  id: string;
  amount: number;
  from: string;
}
type Msg = Hello | Roster | SnapMsg | Bye | SfxMsg | Full | Census | BlockEdit | NpcSync | NpcHit;

export type NetRole = 'solo' | 'connecting' | 'host' | 'member';

function hostId(room: string): string {
  return `drh${room}`;
}

function memberId(room: string): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  const buf = new Uint32Array(6);
  crypto.getRandomValues(buf);
  for (let i = 0; i < 6; i++) s += alphabet[buf[i] % alphabet.length];
  return `drm${room}${s}`;
}

/**
 * WebRTC mesh. The first peer claims `drh` + room code on the public broker
 * and becomes host. Everyone else opens a random id, connects to the host,
 * and the host sends the member list so the joiner dials the rest of the mesh.
 * Each peer then sends its own snapshots directly. A dropped body is removed
 * by the game if no snapshot arrives within 3 seconds.
 */
export class RoomClient {
  role: NetRole = 'solo';
  myId = 'local';
  /** Players in this room, including ourselves. The host's census is authoritative. */
  occupants = 1;
  peer: Peer | null = null;
  private links = new Map<string, DataConnection>();
  private known = new Map<string, { characterId: CharId; name: string }>();
  /** Connections the host has accepted but that have not said hello yet. */
  private pendingJoins = new Set<string>();
  private gone = new Set<string>();
  private retries = new Map<string, number>();
  private leaving = false;
  /** Set while rolling from a full public room so a closed socket does not reclaim it. */
  private overflowing = false;
  private room: string | null = null;
  private characterId: CharId = 'outrunner';
  private displayName = 'Walker 1';
  onHello: (id: string, characterId: CharId, name: string) => void = () => {};
  onSnap: (snap: Snapshot) => void = () => {};
  onLeave: (id: string) => void = () => {};
  onRole: (role: NetRole) => void = () => {};
  onSfx: (event: SfxEvent) => void = () => {};
  onBlock: (edit: BlockEdit) => void = () => {};
  onNpcs: (sync: NpcSync) => void = () => {};
  onNpcHit: (hit: NpcHit) => void = () => {};
  /** The host refused us because the room already holds ROOM_CAPACITY players. */
  onRoomFull: (room: string) => void = () => {};
  onCensus: (count: number, capacity: number) => void = () => {};
  /** Fired when the PeerJS peer exists, including before the broker accepts the id. */
  onPeerReady: (peer: Peer) => void = () => {};
  onPeerGone: () => void = () => {};
  /** A data channel to this peer is open. */
  onLink: (id: string) => void = () => {};

  get linkCount(): number {
    let n = 0;
    for (const conn of this.links.values()) if (conn.open) n++;
    return n;
  }

  linkIds(): string[] {
    return [...this.links.keys()];
  }

  setProfile(characterId: CharId, name: string): void {
    this.characterId = characterId;
    this.displayName = name;
    this.known.set(this.myId, { characterId, name });
  }

  start(room: string | null, characterId: CharId, name: string): void {
    this.characterId = characterId;
    this.displayName = name;
    this.room = room;
    this.leaving = false;
    this.overflowing = false;
    this.pendingJoins.clear();
    this.known.clear();
    this.gone.clear();
    this.occupants = 1;
    if (!room) {
      this.role = 'solo';
      this.myId = 'local';
      this.onRole('solo');
      return;
    }
    this.tryHost(room);
  }

  stop(): void {
    this.leaving = true;
    const bye: Bye = { t: 'bye', id: this.myId };
    for (const conn of this.links.values()) {
      if (conn.open) {
        try { conn.send(bye); } catch { /* already closing */ }
      }
    }
    this.links.clear();
    this.peer?.destroy();
    this.peer = null;
  }

  sendSnap(snap: Snapshot): void {
    this.broadcast({ t: 'snap', s: snap });
  }

  sendSfx(event: Omit<SfxEvent, 'from' | 'type'> & { type?: 'sfx' }): void {
    const msg: SfxMsg = {
      t: 'sfx',
      type: 'sfx',
      sfxId: event.sfxId,
      x: event.x,
      y: event.y,
      z: event.z,
      characterId: event.characterId,
      seq: event.seq,
      from: this.myId,
    };
    this.broadcast(msg);
  }

  sendBlock(x: number, y: number, z: number, id: number): void {
    this.broadcast({ t: 'block', x, y, z, id, from: this.myId });
  }

  sendNpcs(list: NpcPose[]): void {
    this.broadcast({ t: 'npcs', list, from: this.myId });
  }

  sendNpcHit(id: string, amount: number): void {
    this.broadcast({ t: 'npchit', id, amount, from: this.myId });
  }

  private broadcast(msg: SnapMsg | SfxMsg | BlockEdit | NpcSync | NpcHit): void {
    if (this.role === 'solo') return;
    for (const conn of this.links.values()) {
      if (conn.open) {
        try { conn.send(msg); } catch { /* ignore a closed socket */ }
      }
    }
  }

  private setRole(role: NetRole): void {
    this.role = role;
    this.onRole(role);
  }

  private tryHost(room: string): void {
    this.setRole('connecting');
    const id = hostId(room);
    this.destroyPeer();
    const peer = new Peer(id, BROKER);
    this.peer = peer;
    this.myId = id;
    this.onPeerReady(peer);
    let settled = false;
    peer.on('open', () => {
      settled = true;
      this.myId = id;
      this.onPeerReady(peer);
      this.setRole('host');
      this.known.set(id, { characterId: this.characterId, name: this.displayName });
      this.noteOccupants(this.known.size);
    });
    peer.on('connection', (conn) => this.attach(conn));
    peer.on('disconnected', () => {
      if (this.peer !== peer || this.leaving || this.overflowing) return;
      try { peer.reconnect(); } catch { /* broker will retry */ }
    });
    peer.on('error', (err: { type?: string }) => {
      if (this.peer !== peer || this.leaving || this.overflowing) return;
      if (err.type === 'unavailable-id' && !settled) {
        settled = true;
        this.destroyPeer();
        this.tryMember(room);
        return;
      }
      if (err.type === 'peer-unavailable') return;
      console.warn('dryreach room', err.type || 'error');
    });
  }

  private tryMember(room: string): void {
    this.setRole('connecting');
    const id = memberId(room);
    this.destroyPeer();
    const peer = new Peer(id, BROKER);
    this.peer = peer;
    this.myId = id;
    this.onPeerReady(peer);
    peer.on('open', () => {
      this.myId = peer.id;
      this.onPeerReady(peer);
      this.setRole('member');
      this.known.set(this.myId, { characterId: this.characterId, name: this.displayName });
      const host = peer.connect(hostId(room), { reliable: true });
      this.attach(host);
    });
    peer.on('connection', (conn) => this.attach(conn));
    peer.on('disconnected', () => {
      if (this.peer !== peer || this.leaving || this.overflowing) return;
      try { peer.reconnect(); } catch { /* ignore */ }
    });
    peer.on('error', (err: { type?: string }) => {
      if (this.peer !== peer || this.leaving || this.overflowing) return;
      if (err.type === 'peer-unavailable' && this.room) {
        console.warn('dryreach host missing, claiming room');
        this.destroyPeer();
        window.setTimeout(() => {
          if (!this.leaving && this.room) this.tryHost(this.room);
        }, 400);
        return;
      }
      console.warn('dryreach room', err.type || 'error');
    });
  }

  private destroyPeer(): void {
    const peer = this.peer;
    this.peer = null;
    this.links.clear();
    this.onPeerGone();
    if (peer && !peer.destroyed) peer.destroy();
  }

  private occupantSlots(): number {
    return this.known.size + this.pendingJoins.size;
  }

  private noteOccupants(count: number): void {
    this.occupants = Math.max(1, count);
    this.onCensus(this.occupants, ROOM_CAPACITY);
  }

  private rejectFull(conn: DataConnection): void {
    const msg: Full = {
      t: 'full',
      room: this.room ?? '',
      count: this.known.size,
      capacity: ROOM_CAPACITY,
    };
    const finish = () => {
      try { conn.send(msg); } catch { /* already closing */ }
      window.setTimeout(() => {
        try { conn.close(); } catch { /* gone */ }
      }, 40);
    };
    if (conn.open) finish();
    else conn.on('open', finish);
  }

  /** Same path as a host `full` message. Tests use this to prove overflow. */
  receiveFull(room: string): void {
    this.onData({ t: 'full', room, count: ROOM_CAPACITY, capacity: ROOM_CAPACITY });
  }

  private broadcastCensus(): void {
    if (this.role !== 'host' || !this.room) return;
    const msg: Census = {
      t: 'census',
      room: this.room,
      count: this.known.size,
      capacity: ROOM_CAPACITY,
    };
    this.noteOccupants(msg.count);
    for (const conn of this.links.values()) {
      if (conn.open) {
        try { conn.send(msg); } catch { /* ignore a closed socket */ }
      }
    }
  }

  private attach(conn: DataConnection): void {
    const pid = conn.peer;
    if (!pid || pid === this.myId || this.gone.has(pid)) {
      conn.close();
      return;
    }
    if (this.role === 'host' && !hostAcceptsJoin(this.occupantSlots())) {
      this.rejectFull(conn);
      return;
    }
    if (this.role === 'host') this.pendingJoins.add(pid);
    const existing = this.links.get(pid);
    if (existing && existing !== conn) {
      if (existing.open) {
        conn.close();
        return;
      }
      existing.close();
    }
    this.links.set(pid, conn);
    conn.on('open', () => {
      const hello: Hello = {
        t: 'hello',
        id: this.myId,
        characterId: this.characterId,
        name: this.displayName,
      };
      conn.send(hello);
      if (this.role === 'host') this.sendRoster(conn);
      this.onLink(pid);
    });
    conn.on('data', (raw: unknown) => this.onData(raw));
    conn.on('close', () => {
      this.pendingJoins.delete(pid);
      if (this.links.get(pid) === conn) this.links.delete(pid);
      if (this.leaving || this.overflowing || this.gone.has(pid)) {
        this.onLeave(pid);
        return;
      }
      const tries = this.retries.get(pid) ?? 0;
      if (tries < 3 && this.peer && !this.peer.destroyed) {
        this.retries.set(pid, tries + 1);
        window.setTimeout(() => {
          if (this.leaving || this.gone.has(pid) || this.links.has(pid) || !this.peer) return;
          try {
            const again = this.peer.connect(pid, { reliable: true });
            this.attach(again);
          } catch {
            this.onLeave(pid);
          }
        }, 600);
      }
    });
    conn.on('error', () => {
      console.warn('dryreach link');
    });
  }

  private sendRoster(conn: DataConnection): void {
    const members: Roster['members'] = [];
    const push = (id: string, info: { characterId: CharId; name: string }) => {
      if (id !== conn.peer) members.push({ id, characterId: info.characterId, name: info.name });
    };
    for (const [id, info] of this.known) push(id, info);
    if (!this.known.has(this.myId)) {
      push(this.myId, { characterId: this.characterId, name: this.displayName });
    }
    const msg: Roster = { t: 'roster', members };
    if (conn.open) conn.send(msg);
  }

  private onData(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as Msg;
    if (msg.t === 'hello') {
      this.pendingJoins.delete(msg.id);
      this.known.set(msg.id, { characterId: msg.characterId, name: msg.name });
      this.gone.delete(msg.id);
      this.onHello(msg.id, msg.characterId, msg.name);
      if (this.role === 'host') {
        const conn = this.links.get(msg.id);
        if (conn) this.sendRoster(conn);
        for (const other of this.links.values()) {
          if (other.open && other.peer !== msg.id) this.sendRoster(other);
        }
        this.broadcastCensus();
      }
    } else if (msg.t === 'full') {
      if (this.overflowing) return;
      this.overflowing = true;
      this.leaving = true;
      this.onRoomFull(this.room || msg.room);
    } else if (msg.t === 'census') {
      if (this.role !== 'host') this.noteOccupants(msg.count);
    } else if (msg.t === 'roster') {
      for (const member of msg.members) {
        this.known.set(member.id, { characterId: member.characterId, name: member.name });
        this.onHello(member.id, member.characterId, member.name);
        if (member.id === this.myId || this.links.has(member.id) || this.gone.has(member.id)) continue;
        if (!this.peer || this.peer.destroyed) continue;
        const conn = this.peer.connect(member.id, { reliable: true });
        this.attach(conn);
      }
    } else if (msg.t === 'snap') {
      this.known.set(msg.s.id, { characterId: msg.s.characterId, name: msg.s.name });
      this.onHello(msg.s.id, msg.s.characterId, msg.s.name);
      this.onSnap(msg.s);
    } else if (msg.t === 'sfx') {
      if (msg.from === this.myId) return;
      this.onSfx(msg);
    } else if (msg.t === 'block') {
      if (msg.from === this.myId) return;
      this.onBlock(msg);
    } else if (msg.t === 'npcs') {
      if (msg.from === this.myId) return;
      this.onNpcs(msg);
    } else if (msg.t === 'npchit') {
      if (msg.from === this.myId) return;
      this.onNpcHit(msg);
    } else if (msg.t === 'bye') {
      this.gone.add(msg.id);
      this.known.delete(msg.id);
      this.pendingJoins.delete(msg.id);
      const conn = this.links.get(msg.id);
      this.links.delete(msg.id);
      conn?.close();
      this.onLeave(msg.id);
      if (this.role === 'host') this.broadcastCensus();
    }
  }
}
