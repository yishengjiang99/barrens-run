/** Hotbar, bag counts, and a small 2x2 / 3x3 crafting grid. */

import { BLOCK, BLOCK_INFO, HOTBAR_DEFAULTS, type BlockId } from './blocks';

const SAVE_KEY = 'dryreach-pack-v1';

interface Recipe {
  size: 2 | 3;
  grid: (BlockId | 0)[];
  out: BlockId;
  count: number;
}

const RECIPES: Recipe[] = [
  { size: 2, grid: [BLOCK.LOG, 0, 0, 0], out: BLOCK.PLANKS, count: 4 },
  { size: 2, grid: [0, BLOCK.LOG, 0, 0], out: BLOCK.PLANKS, count: 4 },
  { size: 2, grid: [0, 0, BLOCK.LOG, 0], out: BLOCK.PLANKS, count: 4 },
  { size: 2, grid: [0, 0, 0, BLOCK.LOG], out: BLOCK.PLANKS, count: 4 },
  { size: 2, grid: [BLOCK.PLANKS, BLOCK.PLANKS, BLOCK.PLANKS, BLOCK.PLANKS], out: BLOCK.CRAFTING_TABLE, count: 1 },
  { size: 2, grid: [BLOCK.COBBLE, BLOCK.COBBLE, BLOCK.COBBLE, BLOCK.COBBLE], out: BLOCK.STONE, count: 1 },
  { size: 3, grid: [BLOCK.PLANKS, BLOCK.PLANKS, 0, BLOCK.PLANKS, BLOCK.PLANKS, 0, 0, 0, 0], out: BLOCK.CRAFTING_TABLE, count: 1 },
];

export class Pack {
  counts = new Map<number, number>();
  selected = 0;
  craft: (BlockId | 0)[] = new Array(9).fill(0);
  tableOpen = false;

  constructor() {
    this.add(BLOCK.DIRT, 32);
    this.add(BLOCK.GRASS, 16);
    this.add(BLOCK.STONE, 16);
    this.add(BLOCK.LOG, 12);
    this.add(BLOCK.PLANKS, 16);
    this.add(BLOCK.SAND, 16);
    this.add(BLOCK.COBBLE, 16);
    this.add(BLOCK.REDSTONE, 8);
    this.load();
  }

  selectedBlock(): BlockId {
    return HOTBAR_DEFAULTS[this.selected] ?? BLOCK.DIRT;
  }

  add(id: number, n = 1): void {
    if (!BLOCK_INFO[id] || id === BLOCK.AIR || n <= 0) return;
    this.counts.set(id, (this.counts.get(id) ?? 0) + n);
  }

  remove(id: number, n = 1): boolean {
    const have = this.counts.get(id) ?? 0;
    if (have < n) return false;
    if (have === n) this.counts.delete(id);
    else this.counts.set(id, have - n);
    return true;
  }

  count(id: number): number {
    return this.counts.get(id) ?? 0;
  }

  preview(): { out: BlockId; count: number } | null {
    const size = this.tableOpen ? 3 : 2;
    const cells = this.activeCells(size);
    for (const recipe of RECIPES) {
      if (recipe.size !== size && !(recipe.size === 2 && size === 3 && this.fits2in3(recipe, cells))) continue;
      if (recipe.size === size && this.same(recipe.grid, cells)) return { out: recipe.out, count: recipe.count };
    }
    if (size === 3) {
      for (const recipe of RECIPES) {
        if (recipe.size === 2 && this.fits2in3(recipe, cells)) return { out: recipe.out, count: recipe.count };
      }
    }
    return null;
  }

  craftOnce(creative: boolean): boolean {
    const made = this.preview();
    if (!made) return false;
    if (!creative) {
      const size = this.tableOpen ? 3 : 2;
      for (const i of this.activeIndexes(size)) {
        const id = this.craft[i];
        if (id) this.craft[i] = 0;
      }
    }
    this.add(made.out, made.count);
    this.save();
    return true;
  }

  save(): void {
    const data = {
      selected: this.selected,
      counts: [...this.counts.entries()],
    };
    localStorage.setItem(SAVE_KEY, JSON.stringify(data));
  }

  private load(): void {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw) as { selected?: number; counts?: [number, number][] };
      if (Number.isInteger(data.selected)) this.selected = Math.max(0, Math.min(8, data.selected!));
      if (Array.isArray(data.counts)) {
        this.counts.clear();
        for (const [id, n] of data.counts) {
          if (BLOCK_INFO[id] && n > 0) this.counts.set(id, n);
        }
      }
    } catch {
      /* Keep the starter bag. */
    }
  }

  private activeIndexes(size: 2 | 3): number[] {
    return size === 2 ? [0, 1, 3, 4] : [0, 1, 2, 3, 4, 5, 6, 7, 8];
  }

  private activeCells(size: 2 | 3): (BlockId | 0)[] {
    return this.activeIndexes(size).map((i) => this.craft[i] ?? 0);
  }

  private same(a: (BlockId | 0)[], b: (BlockId | 0)[]): boolean {
    if (a.length !== b.length) return false;
    return a.every((v, i) => v === b[i]);
  }

  private fits2in3(recipe: Recipe, cells: (BlockId | 0)[]): boolean {
    const spots = [
      [0, 1, 3, 4],
      [1, 2, 4, 5],
      [3, 4, 6, 7],
      [4, 5, 7, 8],
    ];
    return spots.some((idx) => {
      const slice = idx.map((i) => cells[i] ?? 0);
      if (!this.same(recipe.grid, slice)) return false;
      return cells.every((v, i) => idx.includes(i) || v === 0);
    });
  }
}
