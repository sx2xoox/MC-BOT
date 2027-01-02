import {
  ARMOR_PIECES, armorTier, COOKABLE, COOKED, DIAMOND_ARMOR_TIER, DIAMOND_TIER, IRON_ARMOR_TIER, IRON_TIER, isBed, isLog, isPlanks, STONE_MATERIALS, STONE_TIER,
  toolTier, type ArmorPiece, type ToolKind,
} from './items.ts'

/** survival: 철·다이아 풀셋까지 안전하게. speedrun: 최소 장비로 네더까지 최단. */
export type Route = 'survival' | 'speedrun'

/**
 * 순수 함수 플래너: "지금 가진 것"만 보고 다음 단계를 결정한다.
 * 진행도를 따로 저장하지 않으므로 죽거나 도구가 깨지면 자동으로 부족한 단계로 회귀한다.
 */
export interface Snapshot {
  /** 없으면 survival */
  route?: Route
  /** 없으면 overworld */
  dimension?: string
  night?: boolean
  /** 피글린이 진주를 넉넉히 주는 버전(1.16, 1.16.1)인가 */
  barter?: boolean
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
  /** 짓고 있는 포탈 틀에 이미 놓은 흑요석 */
  obsidianPlaced?: number
  /** 포탈 거푸집을 파기 시작했는가 */
  castSite?: unknown
  /** 네더에 가져갈 식량과 나무를 지상에서 이미 채웠는가 → 땅속에서 조금 쓸 때마다 올라오지 않게 */
  provisioned?: boolean
  /** 엔더의 눈을 던지거나 틀에 끼우기 시작했는가 */
  eyesUsed?: boolean
  /** 방금 나온 포탈의 흑요석을 아직 캐지 않았는가 */
  salvage?: boolean
  bedsReady?: boolean
  /** 시작점 곁의 마을을 털었거나 없음을 확인했는가 */
  looted?: boolean
  /** 드래곤을 잡았는가 */
  dragonDead?: boolean
  /** 흑요석을 만들려고 물을 부어 둔 상태인가 */
  waterPoured?: boolean
}

export type Stage = 'VILLAGE' | 'GET_WOOD' | 'STONE_TOOLS' | 'GET_FOOD' | 'GET_IRON' | 'SMELT_AND_GEAR' | 'NETHER_KIT' | 'DIAMOND_TOOLS' | 'DIAMOND_ARMOR' | 'OBSIDIAN' | 'BEDS' | 'BOW' | 'ENTER_NETHER' | 'SALVAGE' | 'BLAZE_RODS' | 'PEARLS' | 'LEAVE_NETHER' | 'STRONGHOLD' | 'DRAGON' | 'SURVIVE_NIGHT' | 'CLEAR'
/** 밤은 다이아를 캐며 땅속에서 넘기므로 SURVIVE_NIGHT은 대개 이미 끝나 있다. */
export const STAGES: Record<Route, Stage[]> = {
  survival: ['GET_WOOD', 'STONE_TOOLS', 'GET_FOOD', 'GET_IRON', 'SMELT_AND_GEAR', 'DIAMOND_TOOLS', 'DIAMOND_ARMOR', 'SURVIVE_NIGHT', 'CLEAR'],
  speedrun: ['VILLAGE', 'GET_WOOD', 'STONE_TOOLS', 'GET_FOOD', 'GET_IRON', 'SMELT_AND_GEAR', 'NETHER_KIT', 'DIAMOND_TOOLS', 'OBSIDIAN', 'ENTER_NETHER', 'SALVAGE', 'BLAZE_RODS', 'PEARLS', 'LEAVE_NETHER', 'BEDS', 'BOW', 'STRONGHOLD', 'DRAGON', 'CLEAR'],
}

export const FOOD_TARGET = 6
/** 네더에 들어갈 때 이보다 적으면 더 구하고, 구하는 김에 넉넉히 채운다. 블레이즈 한두 마리에 하나꼴로 먹는다 */
export const NETHER_FOOD = 8
/** 요새를 여러 곳 뒤지면 돌 곡괭이를 스무 개까지도 쓴다. 막대기가 없으면 맨손으로 파게 된다 */
export const NETHER_WOOD = 36
/** 이만큼은 있으면 나무만 구하러 땅속에서 올라가지 않는다. 오가는 데 몇 분이 든다 */
const NETHER_WOOD_MIN = 24
const NETHER_FOOD_TARGET = 14
/** 엔드에는 먹을 것이 없다. 이보다 적게 들고 가면 다친 뒤 낫지 못하고 체력 1로 끝까지 버티다 죽는다 */
const END_FOOD = 6
/** 스피드런은 용암 호수 옆에서 곧장 네더로 가므로, 식량을 구하러 다시 올라오지 않게 처음부터 넉넉히 챙긴다 */
export const foodTarget = (s: Snapshot) => (s.route === 'speedrun' ? NETHER_FOOD_TARGET : FOOD_TARGET)
export const COAL_TARGET = 8
export const START_LOGS = 12
/** 모서리를 뺀 최소 네더 포탈 */
export const PORTAL_OBSIDIAN = 10
/** 네더에서 나가는 포탈 몫에 드래곤 앞에 세울 벽 네 칸 */
export const EXIT_OBSIDIAN = PORTAL_OBSIDIAN + 4
/** 피글린과 거래하면 벽 몫은 덤으로 나온다. 하나 캐는 데 9초가 넘는다 */
export const exitObsidian = (s: Snapshot) => (s.barter ? PORTAL_OBSIDIAN : EXIT_OBSIDIAN)
/** 막대 하나가 눈 두 개. 포탈 틀 12칸에 던져서 방향을 찾을 몫 두 개를 더한다 */
export const BLAZE_RODS = 7
/** 엔드 포탈 틀 12칸 몫에 던지다 깨지거나 놓칠 둘. 모자라면 네더까지 되돌아가야 한다 */
export const PEARLS = 13
/** 드래곤이 한 번 앉을 때 둘에서 셋을 터뜨린다 */
export const BEDS = 6
const BEDS_LEFT = 4
/** 만들어 둔 침대와 같은 색 양털 셋씩 */
export const bedCount = (s: Snapshot) => Object.entries(s.items).reduce((n, [name, c]) => n + (isBed(name) ? c : name.endsWith('_wool') ? Math.floor(c / 3) : 0), 0)
export const pearlCount = (s: Snapshot) => (s.items.ender_pearl ?? 0) + (s.items.ender_eye ?? 0)
/** 눈을 만들며 막대가 줄어도 모은 것으로 친다 (가루 둘이 막대 하나) */
/** 눈 열두 개 몫. 먹을 것이 떨어지면 다쳐도 낫지 않으니 이만큼에서 나온다 */
const RODS_LEAST = 6
export const rodsReady = (s: Snapshot) => rodCount(s) >= BLAZE_RODS - 0.5 || (rodCount(s) >= RODS_LEAST && !foodCount(s))
export const rodCount = (s: Snapshot) => (s.items.blaze_rod ?? 0) + ((s.items.blaze_powder ?? 0) + (s.items.ender_eye ?? 0)) / 2
const ARMOR_COST: Record<ArmorPiece, number> = { helmet: 5, chestplate: 8, leggings: 7, boots: 4 }

const count = (s: Snapshot, pred: (n: string) => boolean) =>
  Object.entries(s.items).reduce((sum, [n, c]) => (pred(n) ? sum + c : sum), 0)
const has = (s: Snapshot, n: string) => (s.items[n] ?? 0) > 0

export const bestTool = (s: Snapshot, kind: ToolKind) => Math.max(-1, ...s.tools.map((n) => toolTier(n, kind)))
export const logCount = (s: Snapshot) => count(s, isLog)
export const stoneCount = (s: Snapshot) => count(s, (n) => STONE_MATERIALS.includes(n))
export const coalCount = (s: Snapshot) => (s.items.coal ?? 0) + (s.items.charcoal ?? 0)
export const cookedCount = (s: Snapshot) => count(s, (n) => COOKED.includes(n) || n === 'bread')
export const rawFoodCount = (s: Snapshot) => count(s, (n) => n in COOKABLE)
export const ironCount = (s: Snapshot) => (s.items.raw_iron ?? 0) + (s.items.iron_ingot ?? 0)

const bucketCount = (s: Snapshot) => ['bucket', 'water_bucket', 'lava_bucket'].reduce((n, b) => n + (s.items[b] ?? 0), 0)

/** 상자에서 얻은 철 갑옷이 흉갑 하나만큼 막아 주는가. 그러면 철 여덟 개를 더 캐지 않는다 */
const IRON_GUARD: Record<ArmorPiece, number> = { helmet: 2, chestplate: 6, leggings: 5, boots: 2 }
const clad = (s: Snapshot) => ARMOR_PIECES.reduce((n, p) => n + ([...s.worn, ...Object.keys(s.items).filter((k) => s.items[k] > 0)].some((k) => armorTier(k, p) >= IRON_ARMOR_TIER) ? IRON_GUARD[p] : 0), 0) >= IRON_GUARD.chestplate

/** 아직 없는 철 장비 목록. 앞쪽부터 제작한다(생존 기여도 순). */
export function missingGear(s: Snapshot): { item: string; iron: number }[] {
  const out: { item: string; iron: number }[] = []
  const armor = (piece: ArmorPiece) => {
    const owned = Object.keys(s.items).some((n) => s.items[n] > 0 && armorTier(n, piece) >= IRON_ARMOR_TIER)
    if (!owned) out.push({ item: `iron_${piece}`, iron: ARMOR_COST[piece] })
  }
  if (s.route === 'speedrun') {
    if (!has(s, 'shield')) out.push({ item: 'shield', iron: 1 })
    if (!clad(s)) armor('chestplate') // 첫 철 9개로 방패와 흉갑부터. 맨몸으로 동굴에서 마주친 궁수 둘이면 죽는다
    if (bestTool(s, 'pickaxe') < IRON_TIER) out.push({ item: 'iron_pickaxe', iron: 3 })
    // 하나는 물, 하나는 용암. 포탈을 그 자리에서 굳히는 데 쓴다
    for (let n = bucketCount(s); n < 2; n++) out.push({ item: 'bucket', iron: 3 })
    return out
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
  if (s.route === 'speedrun') return out
  if (bestTool(s, 'sword') < DIAMOND_TIER) out.push({ item: 'diamond_sword', diamonds: 2 })
  for (const piece of ARMOR_PIECES) {
    const owned = Object.keys(s.items).some((n) => s.items[n] > 0 && armorTier(n, piece) >= DIAMOND_ARMOR_TIER)
    if (!owned) out.push({ item: `diamond_${piece}`, diamonds: ARMOR_COST[piece] })
  }
  return out
}
export const diamondToolsReady = (s: Snapshot) => !missingDiamond(s).some((g) => /_(pickaxe|sword)$/.test(g.item))
export const diamondsNeeded = (s: Snapshot) => missingDiamond(s).reduce((sum, g) => sum + g.diamonds, 0)

export const ironNeeded = (s: Snapshot) => missingGear(s).reduce((sum, g) => sum + g.iron, 0) +
  (s.route === 'speedrun' && !has(s, 'flint_and_steel') ? 1 : 0)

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

/** 스피드런은 고기를 들고 다니다 철과 함께 굽는다 */
const foodCount = (s: Snapshot) => cookedCount(s) + (s.route === 'speedrun' ? rawFoodCount(s) : 0)

export const gearComplete = (s: Snapshot) => missingGear(s).length === 0
export function gearWorn(s: Snapshot): boolean {
  return s.worn.includes('shield') && (s.route === 'speedrun' ? (clad(s) ? [] : ['chestplate'] as const) : ARMOR_PIECES).every((p) => s.worn.some((n) => armorTier(n, p) >= IRON_ARMOR_TIER))
}

/** 앞으로 만들 도구·방패·작업대 몫으로 남겨 둘 나무(판자 단위) */
const WOOD_RESERVE = 16

/** 석탄 대신 판자를 태워 n개를 구울 만큼 나무가 넉넉한가 (연료 칸에는 한 수종만 들어간다) */
export function canBurnPlanks(s: Snapshot, n: number): boolean {
  const planks = Math.ceil(n / 1.5)
  const bySpecies: Record<string, number> = {}
  for (const [name, c] of Object.entries(s.items)) {
    if (!isLog(name) && !isPlanks(name)) continue
    const sp = name.replace(/_(log|stem|planks)$/, '')
    bySpecies[sp] = (bySpecies[sp] ?? 0) + (isLog(name) ? c * 4 : c)
  }
  return Math.max(0, ...Object.values(bySpecies)) >= planks && woodUnits(s) - planks >= WOOD_RESERVE
}

/** 장비를 만드는 데 모자란, 지금 구워야 할 원철 */
export const urgentIron = (s: Snapshot) => Math.max(0, Math.min(s.items.raw_iron ?? 0, ironNeeded(s) - (s.items.iron_ingot ?? 0)))

/** 남은 원철을 전부 제련할 연료가 있는가 */
function fuelReady(s: Snapshot): boolean {
  const left = (s.items.raw_iron ?? 0) + rawFoodCount(s) - coalCount(s) * 8
  // 기록을 잴 때는 당장 쓸 철만 나무로 구워도 된다. 철을 다 캐고도 석탄을 찾아 3분을 더 판 적이 있다
  return left <= 0 || canBurnPlanks(s, left) || (s.route === 'speedrun' && !coalCount(s) && canBurnPlanks(s, urgentIron(s)))
}

/** 수정 여덟 개에 하나씩, 빗나갈 몫 네 발 */
export const ARROWS = 12
const armed = (s: Snapshot) => has(s, 'bow') && (s.items.arrow ?? 0) >= ARROWS
export const eyesReady = (s: Snapshot, m: PlanMemory) => m.eyesUsed || has(s, 'ender_eye') || (has(s, 'ender_pearl') && has(s, 'blaze_powder')) || (isStageDone('BLAZE_RODS', s, m) && isStageDone('PEARLS', s, m))

/** 다이아 없이도 포탈을 굳혀 들어갈 수 있는가 */
export const canCast = (s: Snapshot) => s.route === 'speedrun' && !!s.barter && bucketCount(s) >= 2 && has(s, 'water_bucket') && has(s, 'flint_and_steel')

/** 포탈을 굳힐 준비물이 있는가. 다이아와 용암은 땅속에 있으므로, 낮이면 내려가기 전에 지상의 것을 챙긴다 */
const castable = (s: Snapshot) => bucketCount(s) >= 2 && has(s, 'water_bucket') && has(s, 'flint_and_steel') && (!s.night || diamondToolsReady(s))
// 거푸집에서 굳히는 중이면 가방 속 흑요석으로는 남은 칸을 메우지 못한다
const obsidianReady = (s: Snapshot, m: PlanMemory) => (m.castSite ? 0 : s.items.obsidian ?? 0) + (m.obsidianPlaced ?? 0) >= PORTAL_OBSIDIAN

export const beforeNether = (s: Snapshot, m: PlanMemory) => s.route === 'speedrun' && !m.castSite && (obsidianReady(s, m) || castable(s)) && !m.obsidianPlaced && s.dimension !== 'the_nether'

export const provisionedNow = (s: Snapshot, m: PlanMemory) => beforeNether(s, m) && isStageDone('GET_FOOD', s, m) && woodUnits(s) >= NETHER_WOOD_MIN

export function isStageDone(stage: Stage, s: Snapshot, m: PlanMemory): boolean {
  switch (stage) {
    case 'VILLAGE': return m.looted !== false || has(s, 'furnace') || has(s, 'iron_ingot') || has(s, 'bucket') || has(s, 'water_bucket') || s.night || bestTool(s, 'pickaxe') >= STONE_TIER
    case 'GET_WOOD': return woodUnits(s) >= woodNeeded(s) && !(beforeNether(s, m) && !s.night && woodUnits(s) < (m.provisioned ? NETHER_WOOD_MIN / 2 : NETHER_WOOD_MIN))
    case 'STONE_TOOLS':
      return bestTool(s, 'pickaxe') >= STONE_TIER && bestTool(s, 'sword') >= STONE_TIER &&
        bestTool(s, 'axe') >= STONE_TIER && has(s, 'furnace') && has(s, 'crafting_table')
    case 'GET_FOOD':
      // 네더에는 먹을 것이 거의 없다. 다친 뒤 낫지 못하고 굶어 죽으므로, 밤이어도 들어가기 전에 채운다
      if (beforeNether(s, m)) return cookedCount(s) >= (m.provisioned ? NETHER_FOOD / 2 : NETHER_FOOD)
      // 마을에서 챙긴 건초는 광산에 내려가기 전에 빵으로 굽는다. 몇 초면 된다
      if (s.route === 'speedrun' && has(s, 'hay_block') && cookedCount(s) < NETHER_FOOD) return false
      // 그 전에는 밤이면 굴착을 이어 가고 아침에 구한다
      if (s.route === 'speedrun' && s.night) return true
      // 철을 캐고 있었다면 식량은 이미 확보했던 것 (봇을 껐다 켜도 사냥으로 되돌아가지 않게)
      return m.foodSecured || ironCount(s) > 0 || bestTool(s, 'pickaxe') >= IRON_TIER ? foodCount(s) >= 1 : foodCount(s) >= foodTarget(s)
    case 'GET_IRON': return ironNeeded(s) === 0 || (ironCount(s) >= ironNeeded(s) && fuelReady(s))
    case 'SMELT_AND_GEAR': return gearComplete(s) && gearWorn(s)
    case 'NETHER_KIT': return has(s, 'flint_and_steel') && (has(s, 'water_bucket') || !!m.waterPoured || obsidianReady(s, m))
    case 'DIAMOND_TOOLS': return diamondToolsReady(s) || (s.route === 'speedrun' && obsidianReady(s, m))
    case 'DIAMOND_ARMOR': return missingDiamond(s).length === 0
    case 'OBSIDIAN': return obsidianReady(s, m)
    // 엔드에서 쓸 것은 네더를 나와 요새로 가는 길에 구한다
    // 한 번 갖춘 뒤에는 자다가 하나 잃었다고 양을 찾아 되돌아가지 않는다
    case 'BEDS': return !eyesReady(s, m) || count(s, isBed) >= (m.bedsReady ? BEDS_LEFT : BEDS)
    case 'BOW': return !eyesReady(s, m) || armed(s)
    case 'ENTER_NETHER': return s.dimension === 'the_nether'
    // 열 개를 캐는 데 1분 40초가 들고 가스트가 쏘면 끝이 없다. 거래로 가까운 데서 구하는 1.16에서는 들어온 포탈로 돌아간다
    case 'SALVAGE': return !m.salvage || !!s.barter || (s.items.obsidian ?? 0) >= exitObsidian(s)
    case 'BLAZE_RODS': return rodsReady(s)
    case 'PEARLS': return pearlCount(s) >= PEARLS
    case 'LEAVE_NETHER': return s.dimension !== 'the_nether'
    case 'STRONGHOLD': return s.dimension === 'the_end'
    case 'DRAGON': return !!m.dragonDead
    case 'SURVIVE_NIGHT': return m.nightsSurvived >= 1
    case 'CLEAR': return false
  }
}

export function nextStage(s: Snapshot, m: PlanMemory, deferred: ReadonlySet<Stage> = new Set()): Stage {
  // 네더에는 나무도 동물도 없으므로 지상 단계로 되돌아가지 않는다
  if (s.dimension === 'the_nether') return s.route !== 'speedrun' ? 'CLEAR' : (s.barter ? (['SALVAGE', 'PEARLS', 'BLAZE_RODS', 'LEAVE_NETHER'] as const) : (['SALVAGE', 'BLAZE_RODS', 'PEARLS', 'LEAVE_NETHER'] as const)).find((st) => !isStageDone(st, s, m)) ?? 'CLEAR'
  if (s.dimension === 'the_end') return m.dragonDead || s.route !== 'speedrun' ? 'CLEAR' : 'DRAGON'
  // 눈은 요새를 찾을 때에야 만든다. 봇을 껐다 켜도 눈이 있으면 이어서 간다
  // 막대와 진주를 다 모았으면 지상으로 돌아와도 포탈을 다시 짓지 않는다
  // 거미와 스켈레톤은 밤에, 양은 낮에 찾기 쉽다
  // 먹을 것 없이 네더를 나왔으면 그것부터다. 굶은 채로는 다친 것이 낫지 않아 거미 한 마리에도 죽는다
  // 1.16에서는 사막에서 토끼를 쫓느라 9분을 쓴 적이 있어, 요새로 가는 길에 만나는 짐승으로 채운다
  if (s.route === 'speedrun' && !s.barter && eyesReady(s, m) && foodCount(s) < (m.eyesUsed ? 1 : END_FOOD) && !deferred.has('GET_FOOD')) return 'GET_FOOD'
  if (s.route === 'speedrun' && eyesReady(s, m)) return (s.night ? ['BOW', 'BEDS'] as const : ['BEDS', 'BOW'] as const).find((st) => !deferred.has(st) && !isStageDone(st, s, m)) ?? 'STRONGHOLD'
  const next = STAGES[s.route ?? 'survival'].find((st) => !deferred.has(st) && !isStageDone(st, s, m)) ?? 'CLEAR'
  // 준비물은 지상에서 구해야 하므로, 밤이면 땅속 일인 다이아를 먼저 한다
  return next === 'NETHER_KIT' && s.night && !isStageDone('DIAMOND_TOOLS', s, m) ? 'DIAMOND_TOOLS' : next
}

/** 밤에 지하에서 계속할 수 있는 단계인가 (나무·사냥은 지상이 필요) */
export function worksUnderground(stage: Stage, s: Snapshot): boolean {
  if (stage === 'SMELT_AND_GEAR' || stage === 'DIAMOND_TOOLS' || stage === 'DIAMOND_ARMOR' || stage === 'OBSIDIAN' || stage === 'ENTER_NETHER' || stage === 'STRONGHOLD' || stage === 'SURVIVE_NIGHT' || stage === 'CLEAR') return true
  if (stage === 'NETHER_KIT') return bestTool(s, 'pickaxe') >= STONE_TIER
  return (stage === 'GET_IRON' || stage === 'STONE_TOOLS') && (bestTool(s, 'pickaxe') >= 0 || woodUnits(s) >= 8)
}

export const hasBed = (s: Snapshot) => count(s, isBed) > 0
