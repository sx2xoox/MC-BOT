import type { Bot } from 'mineflayer'
import { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { FILLER_BLOCKS } from '../core/items.ts'
import { dig, gatherFiller, inReach, pickup, placeFiller, safeToOpen, sealSelf } from './blocks.ts'
import { isHostile } from './combat.ts'
import { findBlocks } from './gather.ts'
import { fillerCount } from './inventory.ts'
import { goNear } from './move.ts'
import { hasPick, stockPicks } from './picks.ts'
import { inRock, stepPlan, tunnelStep } from './tunnel.ts'
import { dimensionOf, DIRS, FACES, HARMFUL, at, falls, feet, isLiquid, isSolid, openings } from './world.ts'

/** 길 계산에 쓰는 칸의 종류 */
export type Cell = 'open' | 'soft' | 'loose' | 'wood' | 'fence' | 'hard' | 'lava' | 'harm' | 'unknown'
export interface Step { dir: Vec3; dy: -1 | 0 | 1; to: Vec3 }

const DROP = 3 // 이보다 깊이 떨어지는 허공 위를 걷는 것은 위험하다

/** 한 걸음의 비용. 바위 속은 싸고, 허공에 디딤돌을 놓는 걸음은 비싸다. 갈 수 없으면 Infinity. */
export function stepCost(cell: (p: Vec3) => Cell, from: Vec3, dir: Vec3, dy: -1 | 0 | 1, caution = 1): number {
  const { to, clear, floor } = stepPlan(from, dir, dy)
  let cost = 1
  for (const c of clear) {
    const kind = cell(c)
    if (kind === 'lava' || kind === 'harm' || kind === 'hard' || kind === 'unknown') return Infinity
    // 용암과 맞닿은 칸을 열면 쏟아져 들어오고, 이미 열린 칸이라도 밀려서 빠질 수 있다
    if (FACES.some((f) => cell(c.plus(f)) === 'lava')) return Infinity
    // 쏟아질 블록이 막고 있던 용암은 그 블록을 따라 내려온다
    for (let u = c.offset(0, 1, 0); cell(u) === 'loose'; u = u.offset(0, 1, 0)) if (FACES.some((f) => cell(u.plus(f)) === 'lava')) return Infinity
    if (kind === 'soft' || kind === 'loose' || kind === 'fence') cost += 0.6
    if (kind === 'wood') cost += 6 // 도끼가 없으면 한 칸에 3초씩 걸린다
  }
  const ground = cell(floor)
  if (ground === 'lava' || ground === 'harm' || ground === 'unknown' || ground === 'fence') return Infinity
  if (ground === 'open') {
    let depth = 1
    while (depth <= DROP && cell(floor.offset(0, -depth, 0)) === 'open') depth++
    cost += (depth > DROP ? 10 : 4) * caution
  }
  // 트인 곳은 사방에서 불덩이와 화살이 날아온다
  cost += DIRS.filter((d) => cell(to.plus(d).offset(0, 1, 0)) === 'open').length * 1.5 * caution
  return cost
}

/** 허공 걸음이 비싸 정확한 최적을 찾으려면 온 사방을 뒤지게 된다. 조금 돌더라도 목표 쪽부터 본다 */
const GREED = 3
const MAX_NODES = 100_000
/** 용암 바다처럼 온통 트인 곳에서 쓰는 한도. 3초쯤 걸린다 */
const WIDE_NODES = 400_000
const keyOf = (p: Vec3) => (p.x * 65536 + p.z) * 1024 + p.y

interface RouteOptions {
  maxNodes?: number
  /** 이따금 불려 다른 처리에 차례를 넘긴다 */
  pause?: () => Promise<void>
  /** 그 칸에 서는 데 더 매길 비용 */
  extra?: (p: Vec3) => number
  /** 허공과 트인 곳을 얼마나 꺼리는가 */
  caution?: number
}

/**
 * from에서 goal까지 싼 걸음들을 찾는다(A*). 목표 둘레가 대개 좁은 길목이라 거꾸로 goal에서부터 넓혀 간다.
 * maxNodes 안에 못 찾으면 null.
 */
export async function findRoute(cell: (p: Vec3) => Cell, from: Vec3, goal: Vec3, opts: RouteOptions = {}): Promise<Step[] | null> {
  const { maxNodes = MAX_NODES, pause = async () => {}, extra = () => 0, caution = 1 } = opts
  const estimate = (p: Vec3) => Math.max(Math.abs(p.x - from.x) + Math.abs(p.z - from.z), Math.abs(p.y - from.y)) * GREED
  interface Node { p: Vec3; g: number; f: number; prev: Node | null; step: Step | null }
  const heap: Node[] = []
  const push = (n: Node) => {
    heap.push(n)
    for (let i = heap.length - 1; i > 0;) {
      const up = (i - 1) >> 1
      if (heap[up].f <= heap[i].f) break
      ;[heap[up], heap[i]] = [heap[i], heap[up]]; i = up
    }
  }
  const pop = () => {
    const top = heap[0], last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      for (let i = 0; ;) {
        let s = i
        for (const c of [2 * i + 1, 2 * i + 2]) if (c < heap.length && heap[c].f < heap[s].f) s = c
        if (s === i) break
        ;[heap[s], heap[i]] = [heap[i], heap[s]]; i = s
      }
    }
    return top
  }
  const best = new Map<number, number>([[keyOf(goal), 0]])
  const done = new Set<number>()
  push({ p: goal, g: 0, f: estimate(goal), prev: null, step: null })
  for (let n = 0; heap.length && n < maxNodes; n++) {
    if (n % 1000 === 999) await pause()
    const node = pop()
    const key = keyOf(node.p)
    if (done.has(key)) continue
    done.add(key)
    if (node.p.equals(from)) {
      const steps: Step[] = []
      for (let k: Node | null = node; k?.step; k = k.prev) steps.push(k.step)
      return steps
    }
    for (const dir of DIRS) for (const dy of [0, 1, -1] as const) {
      const back = node.p.minus(dir).offset(0, -dy, 0)
      const id = keyOf(back)
      if (done.has(id)) continue
      const g = node.g + stepCost(cell, back, dir, dy, caution) + extra(node.p)
      if (g >= (best.get(id) ?? Infinity)) continue
      best.set(id, g)
      push({ p: back, g, f: g + estimate(back), prev: node, step: { dir, dy, to: node.p } })
    }
  }
  if (process.env.DEBUG_BOT) console.debug(`  · 길 계산 포기: ${done.size}칸 확인, 남은 후보 ${heap.length}`)
  return null
}

/** 월드의 칸을 분류한다. 같은 칸을 여러 번 보므로 기억해 둔다. */
export function classifier(ctx: Ctx): (p: Vec3) => Cell {
  const { bot } = ctx
  const memo = new Map<number, Cell>()
  return (p) => {
    const key = keyOf(p)
    let kind = memo.get(key)
    if (!kind) {
      const b = at(bot, p)
      kind = !b ? 'unknown' : b.name === 'lava' ? 'lava' : HARMFUL.has(b.name) || b.name === 'nether_portal' || isLiquid(b) ? 'harm'
        : b.boundingBox === 'empty' ? 'open' : !b.diggable || /obsidian|ancient_debris|spawner|nether_gold_ore|gilded_blackstone|gold_block|chest|barrel/.test(b.name) ? 'hard' : /_(stem|hyphae|log|wood|planks)$/.test(b.name) ? 'wood'
        : /_(fence|wall|fence_gate)$/.test(b.name) ? 'fence' : falls(b.name) ? 'loose' : 'soft' // 높이가 1.5칸이라 디디고 설 수 없다
      memo.set(key, kind)
    }
    return kind
  }
}

/** 목표가 이 안이면 엄폐하며 간다. 블레이즈는 48칸 밖에서도 쏜다 */
const COVER_RANGE = 40
const DEN_RADIUS = 7
const CROWD_RADIUS = 10
const CROWD_COST = 4
/** 적이 이 안에 있으면 요새가 아니어도 통로를 두르며 간다 */
const HIDE_RANGE = 24
const hostiles = (bot: Bot, range: number) => Object.values(bot.entities).filter((e) => e.isValid && isHostile(e) && e.position.distanceTo(bot.entity.position) < range)
const DEN_COST = 6
/** 다리를 놓고 몸을 숨길 만큼은 남긴다 */
const COVER_RESERVE = 16
/** 스포너 방을 두를 몫. 가는 길에 다 쓰면 도착해서 방을 못 닫는다 */
const DEN_RESERVE = 70
const REFILL_BELOW = 12
/** 블록을 캐러 들른 자리끼리 띄우는 거리 */
const QUARRY_GAP = 12
/** 아직 요새를 찾는 길이면 이만큼은 다리 놓을 몫으로 아낀다 */
const BRIDGE_RESERVE = 48

/** 깊은 허공으로 나가는 걸음이면 통로를 두르고 나아간다. 가스트나 블레이즈의 불덩이에 밀리면 용암까지 떨어진다. */
export async function safeStep(ctx: Ctx, dir: Vec3, dy: -1 | 0 | 1): Promise<boolean> {
  const from = feet(ctx.bot)
  const { floor } = stepPlan(from, dir, dy)
  let deep = true
  for (let k = 0; k <= DROP && deep; k++) deep = !isSolid(at(ctx.bot, floor.offset(0, -k, 0)))
  if (deep && fillerCount(ctx.bot) > BRIDGE_RESERVE) await encase(ctx, from, dir, dy)
  return tunnelStep(ctx, dir, dy)
}

/** 다음 걸음에 비울 칸들의 바깥을 미리 두른다. 앞을 여는 순간에도 밖에서 보이지 않는 통로가 된다. */
async function encase(ctx: Ctx, from: Vec3, dir: Vec3, dy: -1 | 0 | 1) {
  const { bot } = ctx
  const { clear } = stepPlan(from, dir, dy)
  const inside = new Set([from, from.offset(0, 1, 0), ...clear].map(String))
  for (const p of clear.flatMap((c) => FACES.map((f) => c.plus(f)))) {
    if (inside.has(String(p)) || isSolid(at(bot, p))) continue
    if (fillerCount(bot) <= COVER_RESERVE) return
    await attempt(placeFiller(ctx, p))
    ctx.progress()
  }
}

/** 블록을 캘 수 있던 마지막 자리 */
let lastRock: Vec3 | null = null

const QUARRY_RADIUS = 14
/** 바위 속으로 파고들며 막을 블록을 want개까지 모은다. */
export async function quarry(ctx: Ctx, want: number) {
  const { bot } = ctx
  let last: Vec3 | undefined
  const start = feet(bot)
  for (let n = 0; n < want && fillerCount(bot) < want; n++) {
    if (!hasPick(bot)) { await stockPicks(ctx); if (!hasPick(bot)) break } // 맨손으로는 한 칸에 십오 초가 걸린다
    const from = feet(bot)
    const back = last?.scaled(-1)
    // 곧게만 파면 포탈에서 백 칸 넘게 멀어진다. 어느 정도 나갔으면 시작한 자리에 가까워지는 쪽부터 본다
    const away = from.distanceTo(start) > QUARRY_RADIUS
    const near = [...DIRS].sort((a, b) => from.plus(a).distanceTo(start) - from.plus(b).distanceTo(start))
    const dirs = (away ? near : [...(last ? [last] : []), ...DIRS]).filter((d) => !back || !d.equals(back))
    const dir = dirs.find((d) => inRock(bot, from, d, 0))
    if (!dir || !(await tunnelStep(ctx, dir, 0))) break
    last = dir
    ctx.progress()
  }
  if (fillerCount(bot) < want) await attempt(gatherFiller(ctx, want))
  if (process.env.DEBUG_BOT) console.debug(`  · 블록 ${fillerCount(bot)}/${want}개까지 캠`)
}

/** 네더 숲의 바닥은 캐면 네더랙이 된다. 이것을 빼면 온통 숲 바닥인 데서 90초를 헤매고 네 개를 모은다 */
const SURFACE = [...FILLER_BLOCKS, 'warped_nylium', 'crimson_nylium']
/** 둘레에 바위가 없으면 요새 벽돌이든 쌓아 둔 길이든 드러난 블록을 걸어 다니며 캔다. 하나도 못 늘리면 false */
export async function scavenge(ctx: Ctx, want: number, stop: () => boolean = () => false): Promise<boolean> {
  const { bot, memory } = ctx
  const before = fillerCount(bot), end = Date.now() + 90_000
  // 엔드의 섬에서는 얕게 걷어 낸다. 가까운 것부터 캐 내려가면 제가 판 구덩이에 갇힌다
  const inEnd = dimensionOf(bot) === 'the_end', floor = feet(bot).y - (inEnd ? 2 : 12)
  // 분수 둘레에는 드래곤을 칠 자리와 거기로 오르는 계단이 있다
  const kept = (p: Vec3) => inEnd && Math.hypot(p.x, p.z) < 22
  // 캔 것이 밑으로 떨어져 버리지 않게 바로 밑이 막힌 것만 캔다
  const usable = (p: Vec3) => !memory.banned(p) && !kept(p) && p.y >= Math.max(floor, feet(bot).y - 12) && isSolid(at(bot, p.offset(0, -1, 0))) && !isSolid(at(bot, p.offset(0, 1, 0))) && safeToOpen(ctx, p)
  for (let fails = 0; fillerCount(bot) < want && fails < 6 && Date.now() < end && !stop();) {
    const under = feet(bot).offset(0, -1, 0)
    const p = findBlocks(ctx, SURFACE, 32, (q) => !q.equals(under) && usable(q), inEnd ? 20_000 : 1500)[0]
    if (!p) break
    if (!((inReach(ctx, p) || await attempt(goNear(ctx, p, 3, 10_000))) && await attempt(dig(ctx, p)))) { memory.ban(p, 120_000); fails++; continue }
    await attempt(pickup(ctx, 4, undefined, 1500))
    ctx.progress()
  }
  if (process.env.DEBUG_BOT) console.debug(`  · 둘레에서 블록 ${before} → ${fillerCount(bot)}개${stop() ? ' (멈춤)' : ''}`)
  return fillerCount(bot) > before
}

/** 마지막으로 바위였던 자리나 가까운 네더랙 속으로 가서 막을 블록을 want개까지 채운다. */
export async function restock(ctx: Ctx, want: number) {
  const { bot } = ctx
  const rocky = (p: Vec3) => DIRS.some((d) => inRock(bot, p, d, 0))
  const spot = lastRock && lastRock.distanceTo(feet(bot)) < 64 && rocky(lastRock) ? lastRock : findBlocks(ctx, ['netherrack'], 48, (p) => rocky(p), 512)[0]
  if (!spot) throw new SkillFailed('블록을 캘 바위가 없음')
  await routeTo(ctx, spot, undefined, 4)
  await quarry(ctx, want)
}

/** p 둘레 한 칸 안에 물이 있는가 */
const wet = (bot: Bot, p: Vec3) => [0, 1, 2, 3].some((y) => [-1, 0, 1].some((x) => [-1, 0, 1].some((z) => at(bot, p.offset(x, y, z))?.name === 'water')))

/** 되도록 바위 속으로 goal까지 간다. threat을 주면 그 가까이에서는 통로를 두르며 간다. 걸음이 막히면 그 자리에서 다시 계산한다. */
export async function routeTo(ctx: Ctx, goal: Vec3, threat?: Vec3, tries = 6) {
  const { bot } = ctx
  const failed = new Set<string>() // 해 보니 안 되던 칸은 다음 셈에서 뺀다
  const quarried: Vec3[] = []
  for (let t = 0; t < tries; t++) {
    const from = feet(bot)
    if (from.equals(goal)) return
    // 다리 위에 서서 길을 셈하다 불덩이에 밀려 떨어지곤 한다
    if (threat && openings(bot).length > 2) await sealSelf(ctx)
    const cell = classifier(ctx)
    // 적이 어슬렁거리는 트인 곳은 피한다. 피글린 무리는 3초면 철 흉갑을 입은 사람도 죽인다
    const foes = hostiles(bot, 64).map((e) => e.position)
    const crowd = (p: Vec3) => (cell(p) === 'open' || cell(p.offset(0, 1, 0)) === 'open' ? foes.filter((q) => q.distanceTo(p) < CROWD_RADIUS).length * CROWD_COST : 0)
    // 스포너 둘레의 트인 칸은 블레이즈가 태어나 바로 때리는 곳이다. 받침 기둥 속으로 돌아 올라간다
    const extra = (p: Vec3) => (failed.has(String(p)) ? Infinity : !threat || p.equals(goal) || p.distanceTo(threat) > DEN_RADIUS ? crowd(p)
      : [p, ...DIRS.map((d) => p.plus(d))].filter((c) => cell(c.offset(0, 1, 0)) === 'open').length * DEN_COST)
    const pause = async () => { ctx.progress(); await ctx.sleep(1) }
    // 허공이 넓으면 덜 트인 길을 찾다 끝나지 않는다. 그때는 좀 트였어도 이어지는 길로 간다
    const steps = await findRoute(cell, from, goal, { pause, extra }) ?? await findRoute(cell, from, goal, { pause, caution: 0.15, maxNodes: WIDE_NODES, extra: (p) => (failed.has(String(p)) ? Infinity : 0) })
    if (!steps && process.env.DEBUG_BOT) console.debug(`  · 길 없음: 출발 ${from} 둘레 ${DIRS.flatMap((d) => [0, 1, -1].map((y) => `${d.x},${d.z},${y}=${stepCost(cell, from, d, y as 0, 1)}`)).join(' ')} 목표 ${DIRS.map((d) => stepCost(cell, goal.minus(d), d, 0, 1)).join(' ')}`)
    if (!steps) throw new SkillFailed(`${goal}까지 갈 길이 없음`)
    if (process.env.DEBUG_BOT) console.debug(`  · 길 ${from} → ${goal}: ${steps.length}걸음`)
    // 허공 한가운데서 디딤돌이 떨어지면 오도 가도 못한다. 모자라면 떠나기 전에 바위에서 캐 채우고 다시 셈한다
    // 허공에서 오르는 걸음은 디딜 곳과 그 받침까지 두 개가 든다
    const cost = steps.map<number>(({ to, dy }) => (cell(to.offset(0, -1, 0)) !== 'open' ? 0 : dy === 1 ? 2 : 1))
    let stones = cost.reduce((a, b) => a + b, 0)
    const rocky = (p: Vec3) => DIRS.some((d) => inRock(bot, p, d, 0))
    if (stones > 0 && fillerCount(bot) < Math.min(stones, REFILL_BELOW * 2) && !rocky(from)) {
      // 허공에 떠서 디딤돌이 다 떨어졌다. 온 길을 되짚어 바위로 돌아가 캐 온다
      const rock = lastRock
      lastRock = null
      if (!rock || rock.distanceTo(from) > 96) {
        if (await scavenge(ctx, stones + REFILL_BELOW)) continue
        throw new SkillFailed('디딤돌이 모자라고 돌아갈 바위도 모름')
      }
      await routeTo(ctx, rock, threat, 3)
      await quarry(ctx, stones + REFILL_BELOW * 2)
      t--
      continue
    }
    for (const [i, { dir, dy, to }] of steps.entries()) {
      const here = feet(bot)
      if (rocky(here)) lastRock = here
      if (!hasPick(bot)) await stockPicks(ctx) // 맨손으로는 한 걸음에 20초씩 걸린다
      if (fillerCount(bot) < stones + REFILL_BELOW && !quarried.some((q) => q.distanceTo(here) < QUARRY_GAP) && rocky(here)) {
        quarried.push(here)
        await quarry(ctx, stones + REFILL_BELOW * 2)
        if (!feet(bot).equals(here)) { t--; break }
      }
      stones -= cost[i]
      if (fillerCount(bot) < REFILL_BELOW) await attempt(gatherFiller(ctx, REFILL_BELOW * 2))
      if ((threat && fillerCount(bot) > DEN_RESERVE && Math.hypot(threat.x - to.x, threat.z - to.z) < COVER_RANGE) || (fillerCount(bot) > Math.max(stones + COVER_RESERVE, threat ? DEN_RESERVE : 0) && hostiles(bot, HIDE_RANGE).length)) await encase(ctx, feet(bot), dir, dy)
      const t0 = Date.now()
      const ok = await tunnelStep(ctx, dir, dy)
      if (process.env.DEBUG_BOT && (Date.now() - t0 > 1500 || !ok || !feet(bot).equals(to))) console.debug(`  · 걸음 ${to} dy${dy} ${Date.now() - t0}ms ${ok ? '' : '실패'} 지금 ${feet(bot)}`)
      // 바다 밑에서 파 내려가면 물이 굴을 따라 들어와 몇 걸음마다 잠긴다. 지나온 쪽을 막아 끊는다
      if (ok && wet(bot, here) && !isLiquid(at(bot, to))) await attempt(sealSelf(ctx))
      if (!ok || !feet(bot).equals(to)) { if (!to.equals(goal)) failed.add(String(to)); await ctx.sleep(300); break }
      ctx.progress()
    }
  }
  if (!feet(bot).equals(goal)) throw new SkillFailed(`${goal}에 이르지 못함`)
}
