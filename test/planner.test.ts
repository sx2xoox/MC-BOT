import { Vec3 } from 'vec3'
import { castPlan } from '../src/goals/castPortal.ts'
import { framePlan } from '../src/goals/enterNether.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isLog } from '../src/core/items.ts'
import { gearComplete, ironNeeded, isStageDone, missingDiamond, nextStage, woodNeeded, type PlanMemory, type Snapshot } from '../src/core/planner.ts'

const snap = (items: Record<string, number>, worn: string[] = []): Snapshot => ({
  items, worn, tools: Object.keys(items).filter((n) => /_(pickaxe|axe|sword|shovel)$/.test(n)),
})
const mem = (o: Partial<PlanMemory> = {}): PlanMemory => ({ foodSecured: false, nightsSurvived: 0, ...o })
const STONE = { stone_pickaxe: 1, stone_axe: 1, stone_sword: 1, furnace: 1, crafting_table: 1 }
const ARMOR = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']
const IRON = { ...STONE, iron_pickaxe: 1, iron_sword: 1, shield: 1, ...Object.fromEntries(ARMOR.map((n) => [n, 1])) }

test('맨몸이면 나무부터', () => assert.equal(nextStage(snap({}), mem()), 'GET_WOOD'))
test('원목 12개면 돌 도구 단계로', () => assert.equal(nextStage(snap({ oak_log: 12 }), mem()), 'STONE_TOOLS'))
test('수종이 섞여도 합산', () => assert.equal(nextStage(snap({ oak_log: 6, birch_log: 6 }), mem()), 'STONE_TOOLS'))
test('돌 도구 후 식량', () => assert.equal(nextStage(snap({ ...STONE, oak_log: 3 }), mem()), 'GET_FOOD'))
test('식량 확보 후 철', () => {
  assert.equal(nextStage(snap({ ...STONE, oak_log: 3, cooked_beef: 6 }), mem()), 'GET_IRON')
})
test('확보 후 몇 개 먹었다고 사냥으로 되돌아가지 않는다', () => {
  assert.equal(nextStage(snap({ ...STONE, oak_log: 3, cooked_beef: 2 }), mem({ foodSecured: true })), 'GET_IRON')
  assert.equal(nextStage(snap({ ...STONE, oak_log: 3 }), mem({ foodSecured: true })), 'GET_FOOD')
})
test('철 풀셋+방패+검+곡괭이 = 철 30개', () => assert.equal(ironNeeded(snap(STONE)), 30))
test('이미 만든 장비만큼 철 요구량이 줄어든다', () => {
  assert.equal(ironNeeded(snap({ ...STONE, iron_chestplate: 1, shield: 1 })), 21)
})
test('철은 연료까지 있어야 완료', () => {
  const base = { ...STONE, oak_log: 3, raw_iron: 30 }
  const m = mem({ foodSecured: true })
  assert.equal(isStageDone('GET_IRON', snap({ ...base, coal: 3 }), m), false)
  assert.equal(isStageDone('GET_IRON', snap({ ...base, coal: 4 }), m), true)
})
test('석탄이 없어도 나무가 넉넉하면 판자로 굽는다', () => {
  const m = mem({ foodSecured: true })
  assert.equal(isStageDone('GET_IRON', snap({ ...STONE, spruce_planks: 41, raw_iron: 30 }), m), true)
  assert.equal(isStageDone('GET_IRON', snap({ ...STONE, spruce_planks: 30, raw_iron: 30 }), m), false)
  assert.equal(isStageDone('GET_IRON', snap({ ...STONE, spruce_planks: 18, oak_planks: 18, raw_iron: 30 }), m), false)
})
test('스피드런은 밤에 음식이 없어도 캐던 철을 이어 간다', () => {
  const items = { ...STONE, spruce_planks: 40, raw_iron: 5 }
  assert.equal(nextStage({ ...snap(items), route: 'speedrun', night: true }, mem()), 'GET_IRON')
  assert.equal(nextStage({ ...snap(items), route: 'speedrun', night: false }, mem()), 'GET_FOOD')
  // 철이 하나도 없어도 숨어서 기다리지 않고 캐러 간다
  assert.equal(nextStage({ ...snap({ ...STONE, spruce_planks: 40 }), route: 'speedrun', night: true }, mem()), 'GET_IRON')
})
test('제작 도중에도 철 단계로 튕기지 않는다', () => {
  assert.equal(isStageDone('GET_IRON', snap({ ...STONE, shield: 1, iron_sword: 1, iron_ingot: 27 }), mem()), true)
})
test('착용까지 해야 장비 단계 완료', () => {
  const m = mem({ foodSecured: true })
  assert.equal(gearComplete(snap(IRON)), true)
  assert.equal(nextStage(snap({ ...IRON, cooked_beef: 2, stick: 4 }), m), 'SMELT_AND_GEAR')
  assert.equal(nextStage(snap({ ...IRON, cooked_beef: 2, stick: 4 }, [...ARMOR, 'shield']), m), 'DIAMOND_TOOLS')
})
test('곡괭이가 깨지면 돌 도구 단계로 회귀', () => {
  const { stone_pickaxe: _, ...rest } = STONE
  assert.equal(nextStage(snap({ ...rest, oak_log: 12, cooked_beef: 6 }), mem()), 'STONE_TOOLS')
})
test('사망으로 전부 잃으면 처음부터', () => assert.equal(nextStage(snap({}), mem({ nightsSurvived: 1 })), 'GET_WOOD'))
test('보류된 단계는 건너뛴다', () => {
  assert.equal(nextStage(snap({ ...STONE, oak_log: 3 }), mem(), new Set(['GET_FOOD'])), 'GET_IRON')
})
test('다이아 도구를 만들고 나면 나무가 필요 없다', () => {
  assert.equal(woodNeeded(snap(IRON)), 2)
  assert.equal(woodNeeded(snap({ ...IRON, diamond_pickaxe: 1, diamond_sword: 1 })), 0)
})
test('다이아는 도구 5개 → 갑옷 24개, 다 갖추고 밤을 넘기면 클리어', () => {
  const cost = (s: Snapshot) => missingDiamond(s).reduce((n, g) => n + g.diamonds, 0)
  const m = mem({ foodSecured: true })
  const worn = ['iron_helmet', 'diamond_chestplate', 'iron_leggings', 'iron_boots', 'shield']
  const tools = { ...IRON, cooked_beef: 2, diamond_pickaxe: 1, diamond_sword: 1 }
  assert.equal(cost(snap(IRON)), 29)
  assert.equal(missingDiamond(snap(IRON))[0].item, 'diamond_pickaxe')
  assert.equal(nextStage(snap({ ...tools, diamond_chestplate: 1 }, worn), m), 'DIAMOND_ARMOR')
  const full = { ...tools, ...Object.fromEntries(ARMOR.map((n) => [n.replace('iron', 'diamond'), 1])) }
  const fullWorn = [...ARMOR.map((n) => n.replace('iron', 'diamond')), 'shield']
  assert.equal(nextStage(snap(full, fullWorn), m), 'SURVIVE_NIGHT')
  assert.equal(nextStage(snap(full, fullWorn), { ...m, nightsSurvived: 1 }), 'CLEAR')
})
test('철 곡괭이가 깨지면 철을 다시 구한다', () => {
  const { iron_pickaxe: _, ...rest } = IRON
  assert.equal(nextStage(snap({ ...rest, cooked_beef: 2, oak_planks: 8 }, [...ARMOR, 'shield']), mem({ foodSecured: true })), 'GET_IRON')
})
test('스피드런: 최소 철 장비 → 준비물 → 다이아 곡괭이 → 흑요석 → 네더', () => {
  const run = (items: Record<string, number>, worn: string[] = [], o: Partial<Snapshot> = {}): Snapshot => ({ ...snap(items, worn), route: 'speedrun', ...o })
  const m = mem({ foodSecured: true })
  const base = { ...STONE, cooked_beef: 3, stick: 4 }
  assert.equal(ironNeeded(run(base)), 19)
  const geared = { ...base, shield: 1, iron_pickaxe: 1, bucket: 2, iron_chestplate: 1, iron_ingot: 1 }
  const worn = ['shield', 'iron_chestplate']
  assert.equal(nextStage(run(geared, worn), m), 'NETHER_KIT')
  assert.equal(nextStage(run(geared, worn, { night: true }), m), 'DIAMOND_TOOLS')
  const { bucket: _b, iron_ingot: _i, ...rest } = geared
  const kit = { ...rest, cooked_beef: 8, oak_planks: 24, bucket: 1, water_bucket: 1, flint_and_steel: 1 }
  assert.equal(nextStage(run(kit, worn), m), 'DIAMOND_TOOLS')
  assert.equal(nextStage(run({ ...kit, diamond_pickaxe: 1 }, worn), m), 'OBSIDIAN')
  // 파기 전에 식량을 채우고, 거푸집을 파기 시작했으면 되돌아가지 않는다
  assert.equal(nextStage(run({ ...kit, cooked_beef: 3, diamond_pickaxe: 1 }, worn), m), 'GET_FOOD')
  assert.equal(nextStage(run({ ...kit, cooked_beef: 3, diamond_pickaxe: 1 }, worn), { ...m, castSite: {} }), 'OBSIDIAN')
  const { water_bucket: _w, ...poured } = { ...kit, bucket: 2, diamond_pickaxe: 1 }
  assert.equal(nextStage(run(poured, worn), { ...m, waterPoured: true }), 'OBSIDIAN')
  assert.equal(nextStage(run(poured, worn), m), 'NETHER_KIT')
  assert.equal(nextStage(run({ ...poured, obsidian: 4 }, worn), { ...m, obsidianPlaced: 6 }), 'ENTER_NETHER')
  assert.equal(nextStage(run({}, [], { dimension: 'the_nether' }), m), 'BLAZE_RODS')
  assert.equal(nextStage(run({ blaze_rod: 8 }, [], { dimension: 'the_nether' }), m), 'PEARLS')
  assert.equal(nextStage(run({ blaze_rod: 2, blaze_powder: 2, ender_eye: 10, ender_pearl: 4 }, [], { dimension: 'the_nether' }), m), 'LEAVE_NETHER')
  // 침대와 활은 네더를 나온 뒤에. 낮에는 양부터, 밤에는 거미와 스켈레톤부터 찾는다
  // 먹을 것 없이 네더를 나왔으면 그것부터 구한다
  assert.equal(nextStage(run({ blaze_rod: 8, ender_pearl: 14 }), m), 'GET_FOOD')
  assert.equal(nextStage(run({ blaze_rod: 8, ender_pearl: 14 }), m, new Set(['GET_FOOD'])), 'BEDS')
  // 엔드에는 먹을 것이 없으므로 한두 개로는 떠나지 않는다
  assert.equal(nextStage(run({ beef: 3, blaze_rod: 8, ender_pearl: 14 }), m), 'GET_FOOD')
  assert.equal(nextStage(run({ beef: 6, blaze_rod: 8, ender_pearl: 14 }), m), 'BEDS')
  assert.equal(nextStage(run({ beef: 6, blaze_rod: 8, ender_pearl: 14 }, [], { night: true }), m), 'BOW')
  assert.equal(nextStage(run({ beef: 6, blaze_rod: 8, ender_pearl: 14, white_bed: 6 }), m), 'BOW')
  assert.equal(nextStage(run({ beef: 6, blaze_rod: 8, ender_pearl: 14, white_bed: 6, bow: 1, arrow: 12 }), m), 'STRONGHOLD')
  assert.equal(nextStage(run({ beef: 6, blaze_rod: 8, ender_pearl: 14 }), m, new Set(['BEDS', 'BOW'])), 'STRONGHOLD')
  // 눈을 던지거나 끼우느라 줄어도 진주를 다시 모으러 가지 않는다
  assert.equal(nextStage(run({ beef: 1, blaze_powder: 1, ender_eye: 4 }), { ...m, eyesUsed: true }, new Set(['BEDS', 'BOW'])), 'STRONGHOLD')
  assert.equal(nextStage(run({}, [], { dimension: 'the_end' }), { ...m, eyesUsed: true }), 'DRAGON')
})
test('원목 분류', () => {
  assert.ok(isLog('dark_oak_log')); assert.ok(isLog('crimson_stem'))
  assert.ok(!isLog('stripped_oak_log')); assert.ok(!isLog('mushroom_stem')); assert.ok(!isLog('oak_planks'))
})
test('네더에 들어가기 전에 식량을 채운다', () => {
  const m = mem({ foodSecured: true })
  const s = (food: number, extra: Partial<Snapshot> = {}): Snapshot => ({ ...snap({ ...STONE, iron_pickaxe: 1, obsidian: 10, cooked_beef: food }), route: 'speedrun', night: false, dimension: 'overworld', ...extra })
  assert.equal(isStageDone('GET_FOOD', s(7), m), false)
  assert.equal(isStageDone('GET_FOOD', s(8), m), true)
  assert.equal(isStageDone('GET_FOOD', s(2, { night: true }), m), false) // 굶으며 들어가느니 밤에도 사냥한다
  assert.equal(isStageDone('GET_FOOD', s(1), mem({ foodSecured: true, obsidianPlaced: 4 })), true) // 짓던 포탈은 마저 짓는다
})

test('다이아를 캐러 내려가기 전에 지상에서 식량과 나무를 채우고, 채운 뒤에는 조금 써도 올라오지 않는다', () => {
  const s = (food: number, planks: number): Snapshot => ({ ...snap({ ...STONE, iron_pickaxe: 1, shield: 1, iron_chestplate: 1, bucket: 1, water_bucket: 1, flint_and_steel: 1, cooked_beef: food, oak_planks: planks }, ['shield', 'iron_chestplate']), route: 'speedrun' })
  const m = mem({ foodSecured: true })
  assert.equal(nextStage(s(3, 30), m), 'GET_FOOD')
  assert.equal(nextStage(s(8, 10), m), 'GET_WOOD')
  assert.equal(nextStage(s(8, 30), m), 'DIAMOND_TOOLS')
  assert.equal(nextStage({ ...s(3, 10), night: true }, m), 'DIAMOND_TOOLS')
  assert.equal(nextStage(s(5, 14), { ...m, provisioned: true }), 'DIAMOND_TOOLS')
})

test('피글린이 진주를 주는 버전에서는 막대보다 진주를 먼저 모은다', () => {
  const s = { route: 'speedrun' as const, dimension: 'the_nether', items: {}, tools: [], worn: [] }
  const m = { foodSecured: true, nightsSurvived: 0 }
  assert.equal(nextStage({ ...s, barter: true }, m), 'PEARLS')
  assert.equal(nextStage(s, m), 'BLAZE_RODS')
  assert.equal(nextStage({ ...s, barter: true, items: { ender_pearl: 14 } }, m), 'BLAZE_RODS')
})

test('포탈 거푸집: 용암을 붓는 칸은 틀의 흑요석 열 칸과 같고 파낼 칸에 든다', () => {
  const site = { origin: new Vec3(3, 11, -5), dir: new Vec3(0, 0, 1) }
  const plan = castPlan(site)
  const keys = (v: Vec3[]) => v.map(String).sort()
  assert.deepEqual(keys(plan.pours.map((p) => p.pos)), keys(framePlan(site).filter((f) => f.obsidian).map((f) => f.pos)))
  const hollow = new Set(plan.hollow.map(String)), wall = new Set(plan.wall.map(String))
  for (const p of plan.pours) { assert.ok(hollow.has(String(p.pos))); assert.ok(hollow.has(String(p.water))) }
  for (const h of hollow) assert.ok(!wall.has(h))
  assert.ok(wall.has(String(plan.stand.offset(0, -1, 0))))
})
