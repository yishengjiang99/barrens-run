/** Savanna block set adapted from BrowserCraft (mc4). Original Dryreach names and colors. */

export const BLOCK = {
  AIR: 0,
  GRASS: 1,
  DIRT: 2,
  STONE: 3,
  LOG: 4,
  LEAVES: 5,
  SAND: 6,
  PLANKS: 7,
  COBBLE: 8,
  CRAFTING_TABLE: 9,
  REDSTONE: 10,
} as const;

export type BlockId = (typeof BLOCK)[keyof typeof BLOCK];

export interface BlockInfo {
  id: BlockId;
  name: string;
  color: number;
  solid: boolean;
  hardness: number;
  drop: BlockId;
}

export const BLOCK_INFO: Record<number, BlockInfo> = {
  [BLOCK.AIR]: { id: BLOCK.AIR, name: 'Air', color: 0x000000, solid: false, hardness: 0, drop: BLOCK.AIR },
  [BLOCK.GRASS]: { id: BLOCK.GRASS, name: 'Grass', color: 0x8a7a32, solid: true, hardness: 0.45, drop: BLOCK.DIRT },
  [BLOCK.DIRT]: { id: BLOCK.DIRT, name: 'Dirt', color: 0x8a5a32, solid: true, hardness: 0.4, drop: BLOCK.DIRT },
  [BLOCK.STONE]: { id: BLOCK.STONE, name: 'Stone', color: 0x8d6a52, solid: true, hardness: 1.1, drop: BLOCK.COBBLE },
  [BLOCK.LOG]: { id: BLOCK.LOG, name: 'Log', color: 0x6b4428, solid: true, hardness: 0.85, drop: BLOCK.LOG },
  [BLOCK.LEAVES]: { id: BLOCK.LEAVES, name: 'Leaves', color: 0x6a7030, solid: true, hardness: 0.2, drop: BLOCK.LEAVES },
  [BLOCK.SAND]: { id: BLOCK.SAND, name: 'Sand', color: 0xc4a46a, solid: true, hardness: 0.5, drop: BLOCK.SAND },
  [BLOCK.PLANKS]: { id: BLOCK.PLANKS, name: 'Planks', color: 0xb98854, solid: true, hardness: 0.75, drop: BLOCK.PLANKS },
  [BLOCK.COBBLE]: { id: BLOCK.COBBLE, name: 'Cobble', color: 0x7a6554, solid: true, hardness: 0.95, drop: BLOCK.COBBLE },
  [BLOCK.CRAFTING_TABLE]: { id: BLOCK.CRAFTING_TABLE, name: 'Craft Table', color: 0x8f5f38, solid: true, hardness: 1.0, drop: BLOCK.CRAFTING_TABLE },
  [BLOCK.REDSTONE]: { id: BLOCK.REDSTONE, name: 'Red Rock', color: 0xa85a3a, solid: true, hardness: 1.15, drop: BLOCK.REDSTONE },
};

export const HOTBAR_DEFAULTS: BlockId[] = [
  BLOCK.GRASS,
  BLOCK.DIRT,
  BLOCK.STONE,
  BLOCK.LOG,
  BLOCK.PLANKS,
  BLOCK.SAND,
  BLOCK.CRAFTING_TABLE,
  BLOCK.COBBLE,
  BLOCK.REDSTONE,
];

export function isSolid(id: number): boolean {
  return !!BLOCK_INFO[id]?.solid;
}
