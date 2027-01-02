/** 아이템 이름 분류. mineflayer에 의존하지 않는 순수 데이터라 단독 테스트가 가능하다. */
export const isLog = (n: string) => /^(?!stripped_).*_(log|stem)$/.test(n) && !/(mushroom|melon|pumpkin)_stem$/.test(n) // 수박·호박 줄기는 나무가 아니다
export const isPlanks = (n: string) => n.endsWith('_planks')
export const isWool = (n: string) => n.endsWith('_wool')
export const isBed = (n: string) => n.endsWith('_bed')

/** 돌 도구·화로 재료로 서로 섞어 쓸 수 있는 아이템 */
export const STONE_MATERIALS = ['cobblestone', 'cobbled_deepslate', 'blackstone']
/** 캐면 STONE_MATERIALS가 나오는 블록 */
export const STONE_BLOCKS = ['stone', 'cobblestone', 'mossy_cobblestone', 'deepslate', 'cobbled_deepslate', 'blackstone']
/** 벙커·다리·용암 봉쇄에 쓰는 블록 (먼저 버려도 아깝지 않은 것부터) */
export const FILLER_BLOCKS = ['dirt', 'andesite', 'diorite', 'granite', 'tuff', 'netherrack', 'nether_bricks', 'soul_sand', 'soul_soil', 'basalt', 'blackstone', 'nether_wart_block', 'warped_wart_block', 'end_stone', 'cobbled_deepslate', 'cobblestone']

export const IRON_ORES = ['iron_ore', 'deepslate_iron_ore']
export const GOLD_ORES = ['gold_ore', 'deepslate_gold_ore']
export const DIAMOND_ORES = ['diamond_ore', 'deepslate_diamond_ore']
export const COAL_ORES = ['coal_ore', 'deepslate_coal_ore']

export const COOKABLE: Record<string, string> = {
  beef: 'cooked_beef', porkchop: 'cooked_porkchop', mutton: 'cooked_mutton', chicken: 'cooked_chicken',
  rabbit: 'cooked_rabbit', cod: 'cooked_cod', salmon: 'cooked_salmon',
}
export const COOKED = Object.values(COOKABLE)
/** 먹는 우선순위. 앞쪽일수록 먼저 먹는다. 생닭·썩은 고기는 식중독 위험이라 최후순위. */
export const EDIBLE = [
  ...COOKED, 'bread', 'baked_potato', 'golden_carrot', 'carrot', 'apple', 'sweet_berries', 'melon_slice',
  'beef', 'porkchop', 'mutton', 'rabbit', 'cod', 'salmon', 'chicken', 'rotten_flesh',
]
/** 배고픔이 심할 때(허기 6 이하)만 먹는 음식 */
export const RISKY_FOOD = new Set(['chicken', 'rotten_flesh'])

const TIERS = ['wooden', 'golden', 'stone', 'iron', 'diamond', 'netherite']
const ARMOR_TIERS = ['leather', 'golden', 'chainmail', 'iron', 'diamond', 'netherite']
export const STONE_TIER = TIERS.indexOf('stone')
export const IRON_TIER = TIERS.indexOf('iron')
export const IRON_ARMOR_TIER = ARMOR_TIERS.indexOf('iron')
export const DIAMOND_TIER = TIERS.indexOf('diamond')
export const DIAMOND_ARMOR_TIER = ARMOR_TIERS.indexOf('diamond')

export type ToolKind = 'pickaxe' | 'axe' | 'sword' | 'shovel'
export function toolTier(name: string, kind: ToolKind): number {
  return name.endsWith(`_${kind}`) ? TIERS.indexOf(name.slice(0, -kind.length - 1)) : -1
}

export type ArmorPiece = 'helmet' | 'chestplate' | 'leggings' | 'boots'
export const ARMOR_PIECES: ArmorPiece[] = ['chestplate', 'leggings', 'helmet', 'boots']
export function armorTier(name: string, piece: ArmorPiece): number {
  if (piece === 'helmet' && name === 'turtle_helmet') return ARMOR_TIERS.indexOf('chainmail')
  return name.endsWith(`_${piece}`) ? ARMOR_TIERS.indexOf(name.slice(0, -piece.length - 1)) : -1
}

/** 인벤토리가 찰 때 버려도 되는 것과 남길 개수 */
export const JUNK_KEEP: Record<string, number> = {
  netherrack: 256, nether_bricks: 64, soul_sand: 32, soul_soil: 0, basalt: 32, blackstone: 32, quartz: 0, warped_wart_block: 32, nether_wart_block: 32,
  dirt: 64, cobblestone: 128, cobbled_deepslate: 64, andesite: 0, diorite: 0, granite: 0, tuff: 0, calcite: 0,
  gravel: 4, sand: 0, red_sand: 0, flint: 5, wheat_seeds: 0, rotten_flesh: 0, bone: 0, string: 128, arrow: 64,
  gunpowder: 0, spider_eye: 0, feather: 8, leather: 0, egg: 0, pointed_dripstone: 0, dripstone_block: 0,
  furnace: 1, cocoa_beans: 0, amethyst_block: 0, moss_carpet: 0, azalea: 0, flowering_azalea: 0, rail: 0, smooth_basalt: 0, glow_lichen: 0, kelp: 0, ink_sac: 0, magma_block: 0, shroomlight: 0, crimson_roots: 0, warped_roots: 0,
  clay_ball: 0, raw_copper: 0, redstone: 0, lapis_lazuli: 0, copper_ingot: 0, raw_gold: 8, rabbit_hide: 0, moss_block: 0, sandstone: 0, short_grass: 0, stick: 32,
}

const USEFUL = /_(pickaxe|sword|axe|shovel|helmet|chestplate|leggings|boots|log|stem|planks|wool|bed)$|^(bow|arrow|shield|shears|string|feather|flint|gravel|flint_and_steel|stick|crafting_table|furnace|coal|charcoal|raw_iron|iron_ingot|raw_gold|gold_ingot|gold_nugget|gold_block|golden_boots|diamond|obsidian|ender_pearl|ender_eye|blaze_rod|blaze_powder|bread|hay_block|wheat)$|bucket$/
/** 어느 단계에서든 쓸 데가 있는 것인가 */
export const isUseful = (n: string) => USEFUL.test(n) || n in COOKABLE || COOKED.includes(n) || FILLER_BLOCKS.includes(n)
