/** Personal savanna errands. Progress stays on this traveler; the room shares the fight. */

import { BLOCK } from './blocks';
import type { Pack } from './pack';

export type QuestId = 'stone' | 'trade' | 'shards' | 'rival' | 'warden' | 'done';

const KEY = 'dryreach-quest-v1';

export interface QuestView {
  id: QuestId;
  title: string;
  detail: string;
}

const STEPS: Record<QuestId, QuestView> = {
  stone: { id: 'stone', title: 'Red rock for Oren', detail: 'Dig 4 red rock and bring them to Oren at Bristle Camp.' },
  trade: { id: 'trade', title: 'Sella at the crossing', detail: 'Trade 2 red rock with Sella for a crossing token.' },
  shards: { id: 'shards', title: 'Sunstone shards', detail: 'Gather 3 sunstone shards scattered across the savanna.' },
  rival: { id: 'rival', title: 'Vessa at the ruins', detail: 'Vessa Thorn holds the Sunstone Ruins. Drive her off.' },
  warden: { id: 'warden', title: 'The Cairn Warden', detail: 'The Warden waits on Bone Flats. Break its guard.' },
  done: { id: 'done', title: 'The savanna remembers', detail: 'Oren has your measure. Wander, trade, and keep the flats quiet.' },
};

export class QuestLog {
  step: QuestId = 'stone';
  shards = 0;
  token = false;
  rivalDown = false;
  wardenDown = false;

  constructor() {
    this.load();
  }

  view(): QuestView {
    const base = STEPS[this.step];
    if (this.step === 'shards') return { ...base, detail: `Gather sunstone shards (${this.shards}/3).` };
    return base;
  }

  noteShard(): void {
    this.shards = Math.min(3, this.shards + 1);
    this.advance(null);
    this.save();
  }

  noteRival(): void {
    this.rivalDown = true;
    this.advance(null);
    this.save();
  }

  noteWarden(): void {
    this.wardenDown = true;
    this.advance(null);
    this.save();
  }

  /** Returns a line Oren or Sella should say, and mutates the pack when a handoff lands. */
  talk(who: 'oren' | 'sella', pack: Pack): string {
    if (who === 'oren') {
      if (this.step === 'stone') {
        if (pack.count(BLOCK.REDSTONE) >= 4) {
          pack.remove(BLOCK.REDSTONE, 4);
          this.step = 'trade';
          this.save();
          return 'Good stone. Take the rest of the road to Sella at Four-Roads. She pays fair for red rock.';
        }
        return 'The camp wants red rock, four pieces. The mesas and the deep dirt both hold it. Dig, then come back.';
      }
      if (this.step === 'trade') {
        if (this.token) {
          this.step = 'shards';
          this.save();
          return 'The token is enough. Three sunstone shards next. They catch the low light on the open grass.';
        }
        return 'Sella keeps the crossing stall. Two red rock for her token, then bring the token back here.';
      }
      if (this.step === 'shards') return 'Sunstone shards catch the low light. Three of them, then the ruins will open for you.';
      if (this.step === 'rival') return 'Vessa Thorn walks the ruins. She will not talk until you stand your ground.';
      if (this.step === 'warden') return 'Bone Flats. The Cairn Warden does not wander far from the stones. Hit, then step off the slam.';
      return 'You have walked the whole circuit. Trade with Sella if the pack runs thin, and keep an eye on the flats.';
    }
    if (this.step === 'trade') {
      if (pack.count(BLOCK.REDSTONE) >= 2) {
        pack.remove(BLOCK.REDSTONE, 2);
        this.token = true;
        this.step = 'shards';
        this.save();
        return 'Two red rock, one crossing token. Oren will want to see it. I also buy cobble if you are carrying extra.';
      }
      return 'I trade. Two red rock for a crossing token, or three cobble for a log if you would rather build.';
    }
    if (pack.count(BLOCK.COBBLE) >= 3) {
      pack.remove(BLOCK.COBBLE, 3);
      pack.add(BLOCK.LOG, 1);
      pack.save();
      return 'Three cobble, one log. Come back when the pack is heavy again.';
    }
    return 'Stall is open. Three cobble buys a log. Red rock buys the crossing token once Oren sends you.';
  }

  turnInToken(): string | null {
    if (this.step !== 'trade' || !this.token) return null;
    this.step = 'shards';
    this.save();
    return 'Token received.';
  }

  private advance(pack: Pack | null): void {
    void pack;
    if (this.step === 'shards' && this.shards >= 3) this.step = 'rival';
    if (this.step === 'rival' && this.rivalDown) this.step = 'warden';
    if (this.step === 'warden' && this.wardenDown) this.step = 'done';
  }

  private save(): void {
    localStorage.setItem(KEY, JSON.stringify({
      step: this.step,
      shards: this.shards,
      token: this.token,
      rivalDown: this.rivalDown,
      wardenDown: this.wardenDown,
    }));
  }

  private load(): void {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return;
      const data = JSON.parse(raw) as Partial<QuestLog>;
      if (data.step && data.step in STEPS) this.step = data.step;
      this.shards = Math.max(0, Math.min(3, Number(data.shards) || 0));
      this.token = !!data.token;
      this.rivalDown = !!data.rivalDown;
      this.wardenDown = !!data.wardenDown;
    } catch {
      /* fresh log */
    }
  }
}
