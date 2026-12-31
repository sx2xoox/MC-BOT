import {
  ARMOR_PIECES, armorTier, COOKED, DIAMOND_ARMOR_TIER, DIAMOND_TIER, IRON_ARMOR_TIER, IRON_TIER, isBed, isLog, isPlanks, STONE_MATERIALS, STONE_TIER,
  toolTier, type ArmorPiece, type ToolKind,
} from './items.ts'

/**
 * 순수 함수 플래너: "지금 가진 것"만 보고 다음 단계를 결정한다.
 * 진행도를 따로 저장하지 않으므로 죽거나 도구가 깨지면 자동으로 부족한 단계로 회귀한다.
 */
export interface Snapshot {
  /** 인벤토리 + 장착 슬롯 전체 합계 */
  items: Record<string, number>
  /** 내구도가 거의 바닥나 곧 깨질 도구는 제외한 사용 가능 도구 */
  tools: string[]
  /** 실제 장착 중인 방어구·보조손 아이템 이름 */
  worn: string[]
}

export interface PlanMemory {
  /** 이번 목숨에서 식량 목표(구운 고기 6개)를 한 번 달성했는가 → 먹을 때마다 사냥으로 회귀하는 진동 방지 */
  foodSecured: boolean
  /** 장비 완비 상태로 죽지 않고 넘긴 밤 */
  nightsSurvived: number
}

export type Stage = 'GET_WOOD' | 'STONE_TOOLS' | 'GET_FOOD' | 'GET_IRON' | 'SMELT_AND_GEAR' | 'DIAMOND_TOOLS' | 'DIAMOND_ARMOR' | 'SURVIVE_NIGHT' | 'CLEAR'
/** 밤은 다이아를 캐며 땅속에서 넘기므로 SURVIVE_NIGHT은 대개 이미 끝나 있다. */
export const STAGES: Stage[] = ['GET_WOOD', 'STONE_TOOLS', 'GET_FOOD', 'GET_IRON', 'SMELT_AND_GEAR', 'DIAMOND_TOOLS', 'DIAMOND_ARMOR', 'SURVIVE_NIGHT', 'CLEAR']

export const FOOD_TARGET = 6
export const COAL_TARGET = 8
export const START_LOGS = 12
const FULL_GEAR = 7 // 갑옷 4 + 방패·검·곡괭이
const ARMOR_COST: Record<ArmorPiece, number> = { helmet: 5, chestplate: 8, leggings: 7, boots: 4 }

const count = (s: Snapshot, pred: (n: string) => boolean) =>
  Object.entries(s.items).reduce((sum, [n, c]) => (pred(n) ? sum + c : sum), 0)
const has = (s: Snapshot, n: string) => (s.items[n] ?? 0) > 0

export const bestTool = (s: Snapshot, kind: ToolKind) => Math.max(-1, ...s.tools.map((n) => toolTier(n, kind)))
export const logCount = (s: Snapshot) => count(s, isLog)
export const stoneCount = (s: Snapshot) => count(s, (n) => STONE_MATERIALS.includes(n))
export const coalCount = (s: Snapshot) => (s.items.coal ?? 0) + (s.items.charcoal ?? 0)
export const cookedCount = (s: Snapshot) => count(s, (n) => COOKED.includes(n) || n === 'bread')
export const ironCount = (s: Snapshot) => (s.items.raw_iron ?? 0) + (s.items.iron_ingot ?? 0)

/** 아직 없는 철 장비 목록. 앞쪽부터 제작한다(생존 기여도 순). */
export function missingGear(s: Snapshot): { item: string; iron: number }[] {
  const out: { item: string; iron: number }[] = []
  const armor = (piece: ArmorPiece) => {
    const owned = Object.keys(s.items).some((n) => s.items[n] > 0 && armorTier(n, piece) >= IRON_ARMOR_TIER)
    if (!owned) out.push({ item: `iron_${piece}`, iron: ARMOR_COST[piece] })
  }
  // 철 9개씩 끊어 만들기 좋게: 방패+흉갑 → 검+각반 → 투구+부츠 → 곡괭이
  if (!has(s, 'shield')) out.push({ item: 'shield', iron: 1 })
  armor('chestplate')
  if (bestTool(s, 'sword') < IRON_TIER) out.push({ item: 'iron_sword', iron: 2 })
  armor('leggings'); armor('helmet'); armor('boots')
  if (bestTool(s, 'pickaxe') < IRON_TIER) out.push({ item: 'iron_pickaxe', iron: 3 })
  return out
}

/** 아직 없는 다이아 장비 목록. 곡괭이를 먼저 만들어야 나머지를 빨리 캔다. */
export function missingDiamond(s: Snapshot): { item: string; diamonds: number }[] {
  const out: { item: string; diamonds: number }[] = []
  if (bestTool(s, 'pickaxe') < DIAMOND_TIER) out.push({ item: 'diamond_pickaxe', diamonds: 3 })
  if (bestTool(s, 'sword') < DIAMOND_TIER) out.push({ item: 'diamond_sword', diamonds: 2 })
  for (const piece of ARMOR_PIECES) {
    const owned = Object.keys(s.items).some((n) => s.items[n] > 0 && armorTier(n, piece) >= DIAMOND_ARMOR_TIER)
    if (!owned) out.push({ item: `diamond_${piece}`, diamonds: ARMOR_COST[piece] })
  }
  return out
}
export const diamondToolsReady = (s: Snapshot) => !missingDiamond(s).some((g) => /_(pickaxe|sword)$/.test(g.item))
export const diamondsNeeded = (s: Snapshot) => missingDiamond(s).reduce((sum, g) => sum + g.diamonds, 0)

export const ironNeeded = (s: Snapshot) => missingGear(s).reduce((sum, g) => sum + g.iron, 0)

/** 나무 총량을 판자 단위로 환산 (원목 1 = 판자 4, 막대기 2 = 판자 1) */
export const woodUnits = (s: Snapshot) => logCount(s) * 4 + count(s, isPlanks) + Math.floor((s.items.stick ?? 0) / 2)

/** 다이아 도구까지 앞으로 필요한 최소 나무(판자 단위) */
export function woodNeeded(s: Snapshot): number {
  const pick = bestTool(s, 'pickaxe')
  let need = 0
  if (!has(s, 'crafting_table')) need += 4
  if (pick < 0) need += 4
  if (pick < STONE_TIER) need += 1
  if (bestTool(s, 'sword') < STONE_TIER) need += 1
  if (bestTool(s, 'axe') < STONE_TIER) need += 1
  const gear = missingGear(s).map((g) => g.item)
  if (gear.includes('shield')) need += 6
  if (gear.includes('iron_sword')) need += 1
  if (gear.includes('iron_pickaxe')) need += 1
  // 다이아 도구의 막대기. 철 장비를 만드는 동안에는 나무를 더 구하러 올라가지 않는다
  if (!gear.length && !diamondToolsReady(s)) need += 2
  // 완전 맨손이라면 예비 도구·침대·연료까지 고려해 넉넉히 시작한다
  return pick < 0 && !has(s, 'crafting_table') ? Math.max(need, START_LOGS * 4) : need
}

export const gearComplete = (s: Snapshot) => missingGear(s).length === 0
export function gearWorn(s: Snapshot): boolean {
  return s.worn.includes('shield') && ARMOR_PIECES.every((p) => s.worn.some((n) => armorTier(n, p) >= IRON_ARMOR_TIER))
}

/** 남은 원철을 전부 제련할 석탄이 있는가 */
const fuelReady = (s: Snapshot) => coalCount(s) * 8 >= (s.items.raw_iron ?? 0)

export function isStageDone(stage: Stage, s: Snapshot, m: PlanMemory): boolean {
  switch (stage) {
    case 'GET_WOOD': return woodUnits(s) >= woodNeeded(s)
    case 'STONE_TOOLS':
      return bestTool(s, 'pickaxe') >= STONE_TIER && bestTool(s, 'sword') >= STONE_TIER &&
        bestTool(s, 'axe') >= STONE_TIER && has(s, 'furnace') && has(s, 'crafting_table')
    case 'GET_FOOD':
      // 철을 캐고 있었다면 식량은 이미 확보했던 것 (봇을 껐다 켜도 사냥으로 되돌아가지 않게)
      return m.foodSecured || ironCount(s) > 0 || missingGear(s).length < FULL_GEAR ? cookedCount(s) >= 1 : cookedCount(s) >= FOOD_TARGET
    case 'GET_IRON': return gearComplete(s) || (ironCount(s) >= ironNeeded(s) && fuelReady(s))
    case 'SMELT_AND_GEAR': return gearComplete(s) && gearWorn(s)
    case 'DIAMOND_TOOLS': return diamondToolsReady(s)
    case 'DIAMOND_ARMOR': return missingDiamond(s).length === 0
    case 'SURVIVE_NIGHT': return m.nightsSurvived >= 1
    case 'CLEAR': return false
  }
}

export function nextStage(s: Snapshot, m: PlanMemory, deferred: ReadonlySet<Stage> = new Set()): Stage {
  return STAGES.find((st) => !deferred.has(st) && !isStageDone(st, s, m)) ?? 'CLEAR'
}

/** 밤에 지하에서 계속할 수 있는 단계인가 (나무·사냥은 지상이 필요) */
export function worksUnderground(stage: Stage, s: Snapshot): boolean {
  if (stage === 'SMELT_AND_GEAR' || stage === 'DIAMOND_TOOLS' || stage === 'DIAMOND_ARMOR' || stage === 'SURVIVE_NIGHT' || stage === 'CLEAR') return true
  return (stage === 'GET_IRON' || stage === 'STONE_TOOLS') && (bestTool(s, 'pickaxe') >= 0 || woodUnits(s) >= 8)
}

export const hasBed = (s: Snapshot) => count(s, isBed) > 0
