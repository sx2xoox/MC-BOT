import { predictLanding } from '../src/skills/landing.ts'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { Recipe } from 'prismarine-recipe'
import { Vec3 } from 'vec3'
import { postFor } from '../src/goals/dragon.ts'
import { framePlan } from '../src/goals/enterNether.ts'
import { loadConfig } from '../src/config.ts'
import { formatMs, RunLogger } from '../src/ops/logger.ts'
import { fixCollisions } from '../src/core/physicsFix.ts'
import { fixPickaxeBlocks, scaffoldCell } from '../src/skills/blocks.ts'
import { allot } from '../src/skills/smelt.ts'
import { around } from '../src/goals/crystals.ts'
import { threats } from '../src/skills/combat.ts'
import { fitRecipe } from '../src/skills/craft.ts'
import { stepPlan } from '../src/skills/tunnel.ts'
import { DIRS, FACES } from '../src/skills/world.ts'

const NAMES: Record<number, string> = { 1: 'oak_planks', 2: 'birch_planks', 3: 'iron_ingot', 4: 'cobblestone', 5: 'cobbled_deepslate', 6: 'stick' }
const recipe = (rows: number[][]) => ({ inShape: rows.map((r) => r.map((id) => ({ id, metadata: null, count: 1 }))) }) as unknown as Recipe
const fitted = (rows: number[][], have: [number, number][]) =>
  fitRecipe(recipe(rows), new Map(have), (id) => NAMES[id] ?? '')?.inShape.flat().map((c) => c.id) ?? null
const SHIELD = [[1, 3, 1], [1, 1, 1], [-1, 1, -1]]

test('판자 수종을 섞어 방패를 만든다', () => {
  const ids = fitted(SHIELD, [[1, 4], [2, 2], [3, 1]])!
  assert.equal(ids.filter((i) => i === 1).length, 4)
  assert.equal(ids.filter((i) => i === 2).length, 2)
  assert.deepEqual([ids[1], ids[6], ids[8]], [3, -1, -1])
})
test('총량이 모자라면 만들지 않는다', () => assert.equal(fitted(SHIELD, [[1, 3], [2, 2], [3, 1]]), null))
test('돌 재료도 섞이지만 막대기는 대체되지 않는다', () => {
  const pick = [[4, 4, 4], [-1, 6, -1], [-1, 6, -1]]
  assert.ok(fitted(pick, [[4, 1], [5, 2], [6, 2]]))
  assert.equal(fitted(pick, [[4, 3], [1, 2]]), null)
})

test('계단 굴착 칸 계산', () => {
  const from = new Vec3(0, 64, 0)
  const dir = new Vec3(1, 0, 0)
  const cells = (dy: -1 | 0 | 1) => { const p = stepPlan(from, dir, dy); return { to: `${p.to}`, clear: p.clear.map(String), floor: `${p.floor}` } }
  assert.deepEqual(cells(-1), { to: '(1, 63, 0)', clear: ['(1, 65, 0)', '(1, 64, 0)', '(1, 63, 0)'], floor: '(1, 62, 0)' })
  assert.deepEqual(cells(0), { to: '(1, 64, 0)', clear: ['(1, 65, 0)', '(1, 64, 0)'], floor: '(1, 63, 0)' })
  // 올라갈 때는 점프할 머리 위 공간도 필요하다
  assert.deepEqual(cells(1), { to: '(1, 65, 0)', clear: ['(0, 66, 0)', '(1, 66, 0)', '(1, 65, 0)'], floor: '(1, 64, 0)' })
})

test('설정 기본값과 검증', () => {
  const c = loadConfig({ OWNER_NAME: 'A, B ,' } as NodeJS.ProcessEnv)
  assert.deepEqual([c.host, c.port, c.version, c.owners, c.mineHiddenOres], ['127.0.0.1', 25565, false, ['A', 'B'], false])
  assert.throws(() => loadConfig({ MC_PORT: 'abc' } as NodeJS.ProcessEnv), /MC_PORT/)
  assert.throws(() => loadConfig({ MC_USERNAME: '한글' } as NodeJS.ProcessEnv), /MC_USERNAME/)
})

test('로그 파일명·JSONL·최고 기록 비교', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcbot-'))
  try {
    const at = new Date(2026, 0, 2, 3, 4)
    const a = new RunLogger(dir, at)
    a.startClock()
    assert.equal(path.basename(a.file), 'run-20260102-0304.jsonl')
    a.record('fullIronMs', '철 풀셋', true)
    const b = new RunLogger(dir, at)
    assert.equal(path.basename(b.file), 'run-20260102-0304-2.jsonl', '같은 분에 재실행해도 덮어쓰지 않는다')
    fs.writeFileSync(path.join(dir, 'records.json'), '{"fullIronMs":-5}')
    b.record('fullIronMs', '철 풀셋', true)
    const last = JSON.parse(fs.readFileSync(b.file, 'utf8').trim())
    assert.equal(last.type, 'milestone'); assert.equal(last.isBest, false); assert.equal(last.previousBestMs, -5)
    b.record('stage1ClearMs', '클리어', false)
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'records.json'), 'utf8')).stage1ClearMs, undefined, '이어하기는 기록에 남기지 않는다')
  } finally { fs.rmSync(dir, { recursive: true }) }
  assert.equal(formatMs(3_725_000), '01:02:05')
})

test('머리 위를 막을 때 받침을 자기 몸이 아닌 옆 칸에 놓는다', () => {
  // 발 (0,0,0)·머리 (0,1,0). 머리 높이의 동쪽 벽 하나만 단단하고 천장은 뚫려 있다
  const solid = new Set(['(0, -1, 0)', '(1, 1, 0)'])
  const bot = {
    entity: { position: new Vec3(0.5, 0, 0.5) },
    blockAt: (p: Vec3) => (solid.has(p.toString()) ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
  }
  const base = scaffoldCell({ bot } as never, new Vec3(0, 2, 0))
  assert.equal(base?.toString(), '(1, 2, 0)')
  assert.equal(scaffoldCell({ bot } as never, new Vec3(1, 2, 0)), undefined, '바로 짚을 수 있으면 받침이 필요 없다')
})

test('사방을 막은 뒤에는 모서리 틈으로 보이는 적을 위협으로 치지 않는다', () => {
  const open = new Set<string>()
  const skeleton = { id: 1, name: 'skeleton', isValid: true, height: 1.8, position: new Vec3(4.5, 0, 4.5) }
  const bot = {
    entity: { position: new Vec3(0.5, 0, 0.5) }, entities: { 1: skeleton }, time: { timeOfDay: 14000 },
    blockAt: (p: Vec3) => {
      const body = p.x === 0 && p.z === 0 && (p.y === 0 || p.y === 1)
      const shell = Math.abs(p.x) + Math.abs(p.z) === 1 || (p.x === 0 && p.z === 0)
      return body || !shell || open.has(p.toString()) ? { name: 'air', boundingBox: 'empty' } : { name: 'stone', boundingBox: 'block' }
    },
  }
  assert.equal(threats(bot as never).length, 0)
  open.add('(1, 0, 0)'); open.add('(1, 1, 0)')
  assert.equal(threats(bot as never).length, 1)
})

test('포탈 틀은 흑요석 10개이고, 매번 먼저 놓인 블록이나 바닥을 짚고 놓을 수 있다', () => {
  for (const dir of DIRS) {
    const plan = framePlan({ origin: new Vec3(5, 10, -3), dir })
    assert.equal(plan.filter((f) => f.obsidian).length, 10)
    const placed = new Set<string>()
    for (const { pos } of plan) {
      assert.ok(pos.y === 10 || FACES.some((f) => placed.has(String(pos.plus(f)))), String(pos))
      placed.add(String(pos))
    }
    assert.equal(placed.size, 14)
  }
})

test('1.21 이후 버전에서도 광석과 흑요석을 정상 속도로 캔다', () => {
  const require = createRequire(import.meta.url)
  for (const version of ['1.21.4', '1.21.11']) {
    const registry = require('prismarine-registry')(version)
    const Block = require('prismarine-block')(registry)
    fixPickaxeBlocks(registry)
    const time = (block: string, tool: string) =>
      Block.fromStateId(registry.blocksByName[block].defaultState, 0).digTime(registry.itemsByName[tool].id, false, false, false)
    assert.equal(time('obsidian', 'diamond_pickaxe'), 9400)
    assert.equal(time('iron_ore', 'stone_pickaxe'), 1150)
  }
})

test('벽에 붙은 좌표의 소수 오차 때문에 벽을 뚫고 들어가지 않는다', () => {
  fixCollisions()
  const AABB = createRequire(import.meta.url)('prismarine-physics/lib/aabb')
  const wall = new AABB(0, 0, 1, 1, 1, 2)
  const player = new AABB(0.2, 0, 2.3 - 0.3, 0.8, 1.8, 2.3 + 0.3) // minZ = 1.9999999999999998
  assert.equal(Math.abs(wall.computeOffsetZ(player, -0.2)), 0)
  assert.equal(wall.computeOffsetY(player, -0.5), -0.5) // 붙어 있을 뿐인 벽을 바닥으로 보지도 않는다
  assert.equal(wall.computeOffsetZ(player, 0.2), 0.2)
})

test('드래곤 머리 밑 자리는 사방이 대칭이다', () => {
  // 실측: 동쪽을 보고 앉으면 머리가 x 6.2~7.4에 온다
  const spots = [[1, 0], [0, 1], [-1, 0], [0, -1]].map(([x, z]) => postFor(new Vec3(x, 0, z), 59).stand)
  assert.deepEqual(spots.map((p) => [p.x, p.y, p.z]), [[9, 59, 0], [0, 59, 9], [-9, 59, 0], [0, 59, -9]])
})

test('수정을 쏘러 다닐 때 섬 한가운데를 가로지르지 않는다', () => {
  const mid = around({ x: 39, z: 0 }, { x: -23, z: 0.5 })!
  assert.ok(Math.hypot(mid.x, mid.z) > 25)
  assert.equal(around({ x: 39, z: 0 }, { x: 25, z: 30 }), undefined) // 둘레를 따라가는 길은 그대로 둔다
  assert.equal(around({ x: 30, z: 0 }, { x: 60, z: 0 }), undefined)
})

test('굽는 재료를 화로에 고르게 나눈다', () => {
  const jobs = allot([17, 8, 2], 6)
  assert.ok(jobs.length <= 6)
  for (const [kind, n] of [17, 8, 2].entries()) assert.equal(jobs.filter((j) => j.kind === kind).reduce((a, j) => a + j.amount, 0), n)
  assert.ok(Math.max(...jobs.map((j) => j.amount)) <= 6)
  assert.deepEqual(allot([0, 3], 6), [{ kind: 1, amount: 3 }])
})

test('떨어질 자리: 옆으로 날아가며 떨어져도 닿을 블록과 틱을 맞힌다', () => {
  const ground = (p: Vec3) => p.y === 59
  const straight = predictLanding(ground, new Vec3(0.5, 73, 0.5), new Vec3(0, 0, 0))!
  assert.deepEqual([straight.spot.x, straight.spot.y, straight.spot.z], [0, 59, 0])
  assert.ok(straight.ticks > 15 && straight.ticks < 25)
  const flung = predictLanding(ground, new Vec3(0.5, 73, 0.5), new Vec3(1, 0, 0))!
  assert.ok(flung.spot.x > 6 && flung.spot.x < 12)
  const pressed = predictLanding(ground, new Vec3(0.5, 73, 0.5), new Vec3(0, 0, 0), 80, { x: 0.0255, z: 0 })!
  assert.ok(pressed.spot.x > 1, '떨어지며 앞으로 누르고 있으면 그만큼 앞에 떨어진다')
  const ledge = predictLanding((p) => ground(p) || (p.x === 1 && p.y <= 66), new Vec3(0.8, 73, 0.5), new Vec3(0, 0, 0))!
  assert.deepEqual([ledge.spot.x, ledge.spot.y], [1, 66], '몸 모서리가 턱에 걸린다')
  assert.equal(predictLanding(() => false, new Vec3(0, 73, 0), new Vec3(0, 0, 0), 40), undefined)
})

test('1.16에서는 철광석을 원석으로 읽고, 몹 상태 번호를 하나 당긴다', async () => {
  const { adaptRegistry, meta } = await import('../src/core/compat.ts')
  const load = (await import('prismarine-registry')).default as unknown as (v: string) => never
  const old = load('1.16.1') as { itemsByName: Record<string, { name: string; id: number }> }
  const ore = old.itemsByName.iron_ore.id
  adaptRegistry(old as never)
  assert.equal(old.itemsByName.raw_iron.id, ore)
  const e = { metadata: Array.from({ length: 20 }, (_, i) => i) } as never
  assert.equal(meta(e, 16), 15)
  assert.equal(meta(e, 0), 0)
  adaptRegistry(load('1.21.4'))
  assert.equal(meta(e, 16), 16)
})
