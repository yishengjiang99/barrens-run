/** Opt-in proximity microphone on the PeerJS mesh. */

import type { MediaConnection, Peer } from 'peerjs';
import type { SavannaAudio } from './audio';

export type MicState = 'off' | 'live' | 'muted' | 'denied' | 'missing';

export interface MicSnapshot {
  state: MicState;
  speaking: boolean;
  links: number;
  note: string | null;
  bus: number;
}

const MIC_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

/**
 * One media call per remote peer. The lower peer id places the call so both
 * sides do not open two of them. A silent stream stands in until the mic exists,
 * which lets a listener hear anyone who is already talking.
 */
export class ProximityVoice {
  state: MicState = 'off';
  note: string | null = null;
  private peer: Peer | null = null;
  private myId = '';
  private micStream: MediaStream | null = null;
  private dummyStream: MediaStream | null = null;
  private dummyNodes: AudioNode[] = [];
  private calls = new Map<string, MediaConnection>();
  private micOn = false;

  constructor(
    private audio: SavannaAudio,
    private linkIds: () => string[],
  ) {}

  snapshot(): MicSnapshot {
    const talking = this.micOn && this.state === 'live' && this.audio.micSpeaking;
    return {
      state: this.state,
      speaking: talking,
      links: this.audio.voiceLinks,
      note: this.note,
      bus: this.audio.voiceGain,
    };
  }

  remoteSpeaking(id: string): boolean {
    return this.audio.voiceSpeaking(id);
  }

  attachPeer(peer: Peer, myId: string): void {
    if (this.peer === peer) {
      this.myId = myId;
      return;
    }
    this.peer = peer;
    this.myId = myId;
    peer.on('call', (call) => this.receive(call));
  }

  detachPeer(): void {
    this.peer = null;
    for (const id of [...this.calls.keys()]) this.dropCall(id);
    this.audio.dropAllVoices();
  }

  /** A data-channel neighbor is up. The lower id dials. */
  notePeer(id: string): void {
    if (!this.peer || !id || id === this.myId) return;
    if (this.myId >= id) return;
    if (this.calls.has(id)) return;
    this.placeCall(id);
  }

  dropPeer(id: string): void {
    this.dropCall(id);
  }

  async toggle(): Promise<void> {
    try {
      if (this.state === 'live') {
        this.setTrackEnabled(false);
        this.state = 'muted';
        this.micOn = false;
        this.note = null;
        return;
      }
      if (this.state === 'muted' && this.micStream) {
        this.setTrackEnabled(true);
        this.state = 'live';
        this.micOn = true;
        this.note = null;
        return;
      }
      await this.enable();
    } catch {
      this.state = 'denied';
      this.note = 'Microphone permission was blocked.';
      this.micOn = false;
    }
  }

  private async enable(): Promise<void> {
    this.audio.unlock();
    const devices = navigator.mediaDevices;
    if (!devices || typeof devices.getUserMedia !== 'function') {
      this.state = 'missing';
      this.note = 'This browser has no microphone.';
      this.micOn = false;
      return;
    }
    try {
      const stream = await devices.getUserMedia({ audio: MIC_CONSTRAINTS });
      this.micStream = stream;
      this.setTrackEnabled(true);
      this.state = 'live';
      this.micOn = true;
      this.note = null;
      this.audio.meterMic(stream);
      await this.pushTrack();
      this.dialKnown();
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      this.state = name === 'NotFoundError' || name === 'OverconstrainedError' ? 'missing' : 'denied';
      this.note = this.state === 'missing'
        ? 'No microphone was found.'
        : 'Microphone permission was blocked.';
      this.micOn = false;
    }
  }

  private setTrackEnabled(on: boolean): void {
    const track = this.micStream?.getAudioTracks()[0];
    if (track) track.enabled = on;
  }

  private outbound(): MediaStream {
    if (this.micStream && this.micStream.getAudioTracks().some((track) => track.readyState === 'live')) {
      return this.micStream;
    }
    return this.dummy();
  }

  private dummy(): MediaStream {
    if (this.dummyStream) return this.dummyStream;
    this.audio.unlock();
    const ctx = this.audio.ctx;
    if (!ctx) {
      return new MediaStream();
    }
    const dest = ctx.createMediaStreamDestination();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0;
    osc.frequency.value = 180;
    osc.connect(gain);
    gain.connect(dest);
    osc.start();
    this.dummyNodes.push(osc, gain, dest);
    this.dummyStream = dest.stream;
    return this.dummyStream;
  }

  private placeCall(id: string): void {
    if (!this.peer || this.calls.has(id)) return;
    try {
      const call = this.peer.call(id, this.outbound());
      if (!call) return;
      this.bindCall(call);
    } catch {
      /* the broker or the peer was not ready */
    }
  }

  private receive(call: MediaConnection): void {
    const id = call.peer;
    if (!id || id === this.myId) {
      try { call.close(); } catch { /* already closed */ }
      return;
    }
    const existing = this.calls.get(id);
    if (existing && existing !== call) {
      // Keep the call placed by the lower id.
      if (this.myId < id) {
        try { call.close(); } catch { /* already closed */ }
        return;
      }
      this.dropCall(id);
    }
    try {
      call.answer(this.outbound());
    } catch {
      try { call.close(); } catch { /* already closed */ }
      return;
    }
    this.bindCall(call);
  }

  private bindCall(call: MediaConnection): void {
    const id = call.peer;
    this.calls.set(id, call);
    call.on('stream', (stream) => {
      if (this.calls.get(id) !== call) return;
      this.audio.hearVoice(id, stream);
    });
    call.on('close', () => {
      if (this.calls.get(id) === call) this.calls.delete(id);
      this.audio.dropVoice(id);
    });
    call.on('error', () => {
      if (this.calls.get(id) === call) this.calls.delete(id);
      this.audio.dropVoice(id);
    });
  }

  private dropCall(id: string): void {
    const call = this.calls.get(id);
    this.calls.delete(id);
    this.audio.dropVoice(id);
    if (!call) return;
    try { call.close(); } catch { /* already closed */ }
  }

  private async pushTrack(): Promise<void> {
    const track = this.outbound().getAudioTracks()[0] ?? null;
    if (!track) return;
    for (const call of this.calls.values()) {
      const pc = call.peerConnection;
      if (!pc) continue;
      try {
        const senders = pc.getSenders().filter((sender) => !sender.track || sender.track.kind === 'audio');
        if (senders.length === 0) {
          pc.addTrack(track, this.outbound());
          continue;
        }
        for (const sender of senders) {
          if (sender.track !== track) await sender.replaceTrack(track);
        }
      } catch {
        /* negotiation has not finished; the next toggle retries */
      }
    }
  }

  /** After the mic appears, make sure we dialed every neighbor we are responsible for. */
  private dialKnown(): void {
    for (const id of this.linkIds()) this.notePeer(id);
  }
}
