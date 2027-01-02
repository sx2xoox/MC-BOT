import type { Bot } from 'mineflayer'
import { Vec3 } from 'vec3'
import { netherSpots } from '../core/seedmap.ts'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { bestTool, BLAZE_RODS } from '../core/planner.ts'
import { DIAMOND_TIER } from '../core/items.ts'
import { threats } from '../skills/combat.ts'
import { gatherFiller, placeFiller } from '../skills/blocks.ts'
import { findBlocks } from '../skills/gather.ts'
import { craft, reclaimStations } from '../skills/craft.ts'
import { count, equipBestGear, fillerCount, snapshot } from '../skills/inventory.ts'
import { smelt } from '../skills/smelt.ts'
import { goals, goTo } from '../skills/move.ts'
import { atCell, buildDen, denGaps, denReady, findDen, holdDen, inDen } from '../skills/den.ts'
import { stockPicks } from '../skills/picks.ts'
import { scavenge, restock, routeTo, safeStep } from '../skills/route.ts'
import { dash, inRock, tunnelTo } from '../skills/tunnel.ts'
import { at, DIRS, feet, isSolid, openings, touchesLava } from '../skills/world.ts'

/** 기반암 천장(Y 123부터) 바로 아래는 거의 빈틈없는 바위라 공동·용암 바다·가스트를 피해 곧게 갈 수 있다 */
const TRAVEL_Y = 118
export const SIGHT = 150
/** 이 안이면 바위와 허공을 따져 길을 계산해 간다 */
export const ROUTE_RANGE = 40
const APPROACH = 16
/** 엄폐하며 가는 데와 방을 두르는 데 쓸 블록 */
const DEN_FILLER = 180
const rods = (ctx: Ctx) => count(ctx.bot, 'blaze_rod')

/** 네더 요새를 찾아 스포너 곁에서 블레이즈를 잡아 막대를 모은다. 싸움 자체는 적 대응 인터럽트가 맡는다. */
export async function blazeRods(ctx: Ctx) {
  await armorUp(ctx)
  const spawner = findBlocks(ctx, ['spawner'], SIGHT, (p) => ofFortress(ctx.bot, p))[0]
  if (spawner) return farm(ctx, spawner)
  const bricks = findBlocks(ctx, ['nether_bricks'], SIGHT, undefined, 2000)
  if (bricks.length) return searchFortress(ctx, bricks)
  const hint = ctx.config.seed === null ? undefined : netherSpots(ctx.config.seed, ctx.bot.entity.position).fortresses.map((s) => new Vec3(s.x + 8, TRAVEL_Y, s.z + 8))
    .filter((p) => !ctx.memory.banned(`fort${p}`)).sort((a, b) => a.distanceTo(ctx.bot.entity.position) - b.distanceTo(ctx.bot.entity.position))[0]
  await travel(ctx, hint, ['nether_bricks'], true)
  if (hint && Math.hypot(hint.x - ctx.bot.entity.position.x, hint.z - ctx.bot.entity.position.z) < ROUTE_RANGE) ctx.memory.ban(`fort${hint}`, 60 * 60_000)
}

/**
 * 요새는 432칸 격자마다 하나씩, 칸 안의 0~368 자리에 놓인다(요새 아니면 보루).
 * 그 가운데를 지나는 줄을 따라가면 좌우 시야에 대부분 걸린다.
 */
const GRID = 432
const LANE = 184
const LANE_SLACK = 24
/** 지금 자리에서 가장 가까운 줄까지의 거리(부호 있음) */
export const laneOffset = (v: number) => { const m = (((v - LANE) % GRID) + GRID) % GRID; return (m > GRID / 2 ? GRID - m : -m) || 0 }
/** 줄이 가까운 축을 고르고, 방향은 줄로 가는 길에 덜 되돌아가게 아무 쪽이나 고른다. */
export const pickCourse = (p: Vec3) => (Math.abs(laneOffset(p.z)) <= Math.abs(laneOffset(p.x)) ? 0 : 1) + (Math.random() < 0.5 ? 0 : 2)
/** 줄에서 벗어나 있으면 먼저 줄 쪽으로, 줄 위라면 course로 간다. */
export function laneHeading(course: number, p: Vec3): number {
  const off = laneOffset(course % 2 === 0 ? p.z : p.x)
  if (Math.abs(off) <= LANE_SLACK) return course
  return course % 2 === 0 ? (off > 0 ? 1 : 3) : off > 0 ? 0 : 2
}

/**
 * 천장 가까이까지 올라가 곧게 파며 나아간다. to가 있으면 그 위쪽(가로 32칸 안)까지, 없으면 정해 둔 방향으로 요새가 보일 때까지.
 * 용암에 막히면 돌아가고, 여러 번 막히면 방향을 바꾼다.
 */
export async function travel(ctx: Ctx, to?: Vec3, want = ['nether_bricks'], stopOnSight = !to) {
  const { bot, memory } = ctx
  const seen = () => { noteForest(ctx); return stopOnSight && findBlocks(ctx, want, SIGHT, undefined, 1).length > 0 }
  for (let i = 0, detours = 0; i < 40; i++) {
    const p = bot.entity.position.clone()
    const left = to?.minus(p)
    if (left && Math.hypot(left.x, left.z) < ROUTE_RANGE - 8) return
    const h = left ? DIRS.reduce((best, v, n) => (v.dot(left) > DIRS[best].dot(left) ? n : best), 0) : laneHeading(memory.course ??= pickCourse(p), p)
    const d = DIRS[h]
    const y = feet(bot).y
    const dy = y < TRAVEL_Y - 1 ? 1 : y > TRAVEL_Y + 1 ? -1 : 0
    await stockUp(ctx)
    await stockPicks(ctx)
    if (!dy && await dash(ctx, d, left ? Math.min(24, Math.ceil(left.dot(d))) : 24, () => false) > 0) { if (seen()) return; continue }
    if (dy === 1 && TRAVEL_Y - y > 6 && await ascend(ctx, h)) continue
    if (dy === 1 && await climb(ctx, h)) continue
    let moved = false
    const here = feet(bot)
    for (const step of new Set([dy, 1, 0, -1])) {
      if (moved || walked.includes(String(here.plus(d).offset(0, step, 0)))) continue // 지나온 칸으로 돌아가면 오르내리기만 되풀이한다
      moved = await safeStep(ctx, d, step as -1 | 0 | 1)
    }
    walked.push(String(here), String(feet(bot)))
    if (moved) { if (i % 8 === 7 && seen()) return; continue }
    // 용암 웅덩이나 동굴에 막혔다. 길찾기로 너머까지 돌아가고, 안 되면 옆으로 크게 비킨다
    if (process.env.DEBUG_BOT) console.debug(`  · 우회 ${feet(bot)} 방향 ${h} 블록 ${fillerCount(bot)}`)
    await attempt(goTo(ctx, new goals.GoalNearXZ(p.x + d.x * 20, p.z + d.z * 20, 4), 20_000))
    if (bot.entity.position.minus(p).dot(d) > 6) continue
    if (await dash(ctx, DIRS[(h + side + 4) % 4], 12, () => false) < 3) side = -side as 1 | -1
    if (++detours >= 4) { if (!to) memory.course = (h + side + 4) % 4; return }
  }
}
let side: 1 | -1 = 1

/** 보루에도 마그마 큐브 스포너가 있다. 블레이즈 스포너는 네더 벽돌 단 위에 놓인다 */
const ofFortress = (bot: Bot, p: Vec3) => [-3, -2, -1, 0].flatMap((y) => [-2, -1, 0, 1, 2].flatMap((x) => [-2, -1, 0, 1, 2].map((z) => p.offset(x, y, z)))).filter((q) => at(bot, q)?.name === 'nether_bricks').length >= 4

/** 지나가며 본 뒤틀린 숲. 막대를 모은 뒤 엔더맨을 잡으러 돌아올 곳이다 */
function noteForest(ctx: Ctx) {
  const p = findBlocks(ctx, ['warped_nylium'], SIGHT, undefined, 1)[0]
  if (p) ctx.memory.noteForest(p)
}

/** 다리 놓을 블록이 모자라면 바위 속에서 채운다. 이미 허공 위라면 마지막으로 지나온 바위까지 되돌아간다. */
/** 둘레가 진짜 바위인가. 다리를 두른 제 통로는 캐 봐야 블록이 늘지 않는다. */
function rocky(bot: Bot): boolean {
  let solid = 0
  const f = feet(bot)
  for (let x = -2; x <= 2; x++) for (let y = 0; y <= 2; y++) for (let z = -2; z <= 2; z++) if (isSolid(at(bot, f.offset(x, y, z)))) solid++
  return solid >= 38
}

export async function stockUp(ctx: Ctx, want = 0) {
  const { bot } = ctx
  const inside = () => rocky(bot)
  if (inside()) lastRock = feet(bot)
  if (fillerCount(bot) >= (inside() ? Math.max(want, FILLER_LOW) : 12)) return
  if (!inside()) {
    if (!lastRock || !(await attempt(goTo(ctx, new goals.GoalBlock(lastRock.x, lastRock.y, lastRock.z), 20_000)))) { await scavenge(ctx, Math.max(want, FILLER_LOW)); return }
  }
  for (let n = 0, had = -1; n < 8 && fillerCount(bot) < Math.max(want, FILLER_WANT) && fillerCount(bot) > had; n++) {
    had = fillerCount(bot)
    await attempt(gatherFiller(ctx, Math.max(want, FILLER_WANT)))
  }
}
let lastRock: Vec3 | null = null

/** 한 칸 나아갈 때마다 곡괭이가 2씩 닳아 철·다이아만으로는 1000칸도 못 간다. 남은 조약돌과 나무로 돌 곡괭이를 만들어 쓴다. */
/** 곡괭이를 만들고 남은 다이아가 있으면 검을 만든다. 블레이즈가 네 대가 아니라 세 대에 죽는다. */
let swordTriedAt = 0
/** 남은 철로 채울 갑옷. 값에 비해 많이 막아 주는 것부터 */
const SPARE_ARMOR = [['leggings', 7], ['boots', 4], ['helmet', 5]] as const
let armorTriedAt = 0
/** 블레이즈와 맞붙기 전에 쓰고 남은 철을 구워 갑옷을 보탠다. */
async function armorUp(ctx: Ctx) {
  const { bot, memory } = ctx
  if (inDen(bot, memory.den) || Date.now() < armorTriedAt + 60_000 || openings(bot).length >= 5 || threats(bot).length) return
  const bare = () => { const { worn } = snapshot(bot); return SPARE_ARMOR.filter(([piece]) => !worn.some((n) => n.endsWith(piece))) }
  const next = () => bare().find(([, cost]) => count(bot, 'iron_ingot') + count(bot, 'raw_iron') >= cost)
  if (!next()) return
  armorTriedAt = Date.now()
  if (count(bot, 'iron_ingot') < next()![1]) await attempt(smelt(ctx, 'raw_iron'))
  for (let piece = next(); piece && count(bot, 'iron_ingot') >= piece[1]; piece = next()) {
    if (!(await attempt(craft(ctx, `iron_${piece[0]}`)))) break
    await equipBestGear(ctx)
  }
  await reclaimStations(ctx)
}

async function sharpen(ctx: Ctx) {
  const { bot, memory } = ctx
  const s = snapshot(bot)
  if ((s.items.diamond ?? 0) < 2 || bestTool(s, 'sword') >= DIAMOND_TIER || inDen(bot, memory.den) || Date.now() < swordTriedAt + 60_000) return
  if (openings(bot).length >= 5 || threats(bot).length) return
  swordTriedAt = Date.now()
  await attempt(craft(ctx, 'diamond_sword'))
  await reclaimStations(ctx)
}


/** 바위 속으로만 한 칸 오른다. 위가 비었으면 바위 속에서 옆으로 옮겨 다시 오를 곳을 찾는다. 길이 없으면 false. */
let ascendRetryAt = 0
/** 천장 근처의 바위 속 한 칸을 골라, 되도록 바위 속으로 이어진 길을 셈해 올라간다. */
async function ascend(ctx: Ctx, h: number): Promise<boolean> {
  const { bot } = ctx
  if (Date.now() < ascendRetryAt) return false
  const from = feet(bot)
  const ahead = DIRS[h], aside = DIRS[(h + 1) % 4]
  const solid = (p: Vec3) => isSolid(at(bot, p))
  const spots = [[20, 0], [36, 0], [8, 16], [8, -16], [28, 24], [28, -24], [4, 0]]
    .map(([a, b]) => from.plus(ahead.scaled(a)).plus(aside.scaled(b))).map((p) => p.offset(0, TRAVEL_Y - p.y, 0))
    .filter((p) => solid(p) && solid(p.offset(0, 1, 0)) && !touchesLava(bot, p) && !touchesLava(bot, p.offset(0, 1, 0)))
  for (const p of spots.slice(0, 3)) {
    await attempt(routeTo(ctx, p))
    if (feet(bot).y - from.y > 10) return true
  }
  ascendRetryAt = Date.now() + 60_000
  return false
}

async function climb(ctx: Ctx, h: number): Promise<boolean> {
  const { bot } = ctx
  const from = feet(bot)
  const entering = !walked.includes(String(from))
  walked = walked.slice(-200)
  for (const dy of [1, 0] as const) for (const turn of [0, 1, 3, 2]) {
    const dir = DIRS[(h + turn) % 4]
    if (walked.includes(String(from.plus(dir).offset(0, dy, 0))) || !inRock(bot, from, dir, dy)) continue
    if (await safeStep(ctx, dir, dy)) {
      walked.push(String(feet(bot)))
      // 트인 곳에서 막 들어왔으면 따라오지 못하게 등 뒤를 막는다. 매 칸 막으면 블록이 금세 떨어진다
      if (entering) for (const p of openings(bot)) if (p.minus(feet(bot)).dot(dir) < 0) await attempt(placeFiller(ctx, p))
      return true
    }
  }
  return false
}
let walked: string[] = []
/** 천장 근처에는 큰 공동이 많아 다리를 놓을 블록이 넉넉해야 한다 */
const FILLER_LOW = 40
const FILLER_WANT = 90
/** 스포너 곁에서 이보다 적게 남았으면 물러나 다시 채운다 */
const REFILL = 24

/** 벽돌은 보이는데 스포너가 아직 안 보인다. 안 가 본 쪽 벽돌로 다가가며 청크를 더 읽는다. */
async function searchFortress(ctx: Ctx, bricks: Vec3[]) {
  const { bot, memory, log } = ctx
  const fresh = (p: Vec3) => memory.explored.every((q) => Math.hypot(q.x - p.x, q.z - p.z) > 40)
  // 가까운 데를 다 봤어도 요새는 200칸 넘게 뻗는다. 멀리 이어진 데까지 보고 나서 포기한다
  if (!bricks.some(fresh)) bricks = findBlocks(ctx, ['nether_bricks'], SIGHT, undefined, 30_000)
  const target = bricks.find(fresh)
  if (!target) {
    for (const p of bricks) memory.ban(p, 30 * 60_000)
    log.event('fortress', { pos: feet(bot) }, '이 요새에는 스포너가 없음, 다른 곳을 찾음')
    return
  }
  log.event('fortress', { pos: target }, `네더 요새로 이동 @ ${target} (${Math.round(target.distanceTo(bot.entity.position))}칸)`)
  await travel(ctx, target)
  if (Math.hypot(target.x - bot.entity.position.x, target.z - bot.entity.position.z) > 40) return
  memory.explored.push(target)
}

/** 스포너를 방으로 가두고 나오는 블레이즈를 잡아 막대를 줍는다. */
async function farm(ctx: Ctx, spawner: Vec3) {
  const { bot, log, memory } = ctx
  if (Math.hypot(spawner.x - bot.entity.position.x, spawner.z - bot.entity.position.z) > ROUTE_RANGE) return travel(ctx, spawner)
  await sharpen(ctx)
  await stockPicks(ctx) // 맨손으로는 울타리 한 칸에 10초가 걸린다
  if (!memory.den || !memory.den.spawner.equals(spawner)) {
    const den = findDen(ctx, spawner)
    if (!den) { await tunnelTo(ctx, spawner, 5, { maxSteps: 60 }); throw new SkillFailed('스포너 곁에 자리 잡을 곳이 없음') }
    log.event('fortress', { pos: den.cell }, `블레이즈 스포너 ${spawner} 옆 바닥 속으로 @ ${den.cell}`)
    memory.den = den
  }
  const den = memory.den
  if (!inDen(bot, den) || !denReady(bot, den)) {
    if (feet(bot).distanceTo(den.cell) > 12) await stockUp(ctx, DEN_FILLER)
    // 오는 길에 블록을 다 썼으면 방을 두르지도 몸을 막지도 못한 채 불덩이를 맞는다
    else if (!atCell(bot, den) && fillerCount(bot) < REFILL) await attempt(restock(ctx, DEN_FILLER))
    const lack = denGaps(bot, den).length + 12
    if (atCell(bot, den) && fillerCount(bot) < lack) {
      log.event('den', { filler: fillerCount(bot), lack }, `방을 두를 블록이 모자라 캐러 감 (${fillerCount(bot)}/${lack})`)
      await attempt(restock(ctx, DEN_FILLER))
    }
    const before = feet(bot)
    if (!(await attempt(buildDen(ctx, den)))) {
      if (atCell(bot, den)) return
      memory.ban(den.cell, 60_000); memory.den = null
      // 한 발도 못 뗐으면 멀거나 복잡해 길을 다 못 따진 것이다. 우선 굴을 파 가까이 간다
      if (feet(bot).equals(before) && before.distanceTo(spawner) > APPROACH) await attempt(tunnelTo(ctx, spawner, APPROACH, { maxSteps: 30 }))
      return
    }
  }
  await holdDen(ctx, den, () => rods(ctx) >= BLAZE_RODS, 60_000)
}
