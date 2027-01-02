import type { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { dig, inReach, placeFiller, safeToOpen } from '../skills/blocks.ts'
import { isSource, useBucket } from '../skills/bucket.ts'
import { findBlocks } from '../skills/gather.ts'
import { count, fillerCount } from '../skills/inventory.ts'
import { centerOn, goals, goTo, setLavaside } from '../skills/move.ts'
import { stockUp } from './blazeRods.ts'
import { tunnelTo } from '../skills/tunnel.ts'
import { at, DIRS, feet, FACES, isAir, isLiquid, isPassable, isSolid, sees, touchesLava } from '../skills/world.ts'
import { cell, type Site } from './enterNether.ts'
import { findBank, seekLava } from './getObsidian.ts'

/** 용암 호수에서 이만큼 안에 짓는다 */
const SITE_RANGE = 8
const EYE = 1.62
const SCAN = [0, 1, 2, 3]

interface Cast { /** 봇이 서는 칸 */ stand: Vec3; /** 파낼 칸 */ hollow: Vec3[]; /** 막혀 있어야 하는 칸 */ wall: Vec3[]; /** 붓는 차례. water는 그동안 물을 둘 모서리 */ pours: { pos: Vec3; water: Vec3 }[] }

/**
 * 바위를 파서 포탈 틀 모양의 거푸집을 만든다. 모서리에 둔 물이 틀을 타고 흘러내리는 동안 용암을 부으면 그 자리에서 흑요석이 된다.
 * 앞에는 한 칸 깊이의 도랑이 있어 물이 고이고, 봇은 그 너머 한 칸 높은 턱에 선다.
 */
export function castPlan(site: Site): Cast {
  const c = (across: number, up: number, depth = 0) => cell(site, across, up, depth)
  const hollow: Vec3[] = [], wall: Vec3[] = []
  for (const a of SCAN) for (let up = 0; up < 5; up++) {
    if (up || a === 1 || a === 2) hollow.push(c(a, up)); else wall.push(c(a, up))
    hollow.push(c(a, up, 1))
    wall.push(c(a, up, -1))
  }
  // 한 칸 폭이면 오른쪽 위 모서리의 물이 벽에 가려 거둘 수 없다
  for (const up of [1, 2, 3]) hollow.push(c(1, up, 2), c(2, up, 2))
  for (const a of SCAN) wall.push(c(a, -1, 1), c(a, 0, 2))
  wall.push(c(1, -1), c(2, -1))
  for (const a of [-1, 4]) for (const d of [0, 1]) for (let up = 0; up < 5; up++) wall.push(c(a, up, d))
  const left = c(0, 4), right = c(3, 4)
  return {
    stand: c(1, 1, 2), hollow, wall,
    pours: [
      ...[c(0, 1), c(0, 2), c(0, 3), c(2, 0), c(1, 0)].map((pos) => ({ pos, water: left })),
      ...[c(3, 1), c(3, 2), c(3, 3), c(1, 4), c(2, 4)].map((pos) => ({ pos, water: right })),
    ],
  }
}

/** 용암과 물로 포탈 틀을 그 자리에서 굳힌다. 다이아 곡괭이가 필요 없다. */
export async function castPortal(ctx: Ctx): Promise<Site> {
  setLavaside(ctx.bot, true)
  try { return await cast(ctx) } finally { setLavaside(ctx.bot, false) }
}

let tried = ''
/** 한 자리에서 이만큼 헛돌면 굳힌 것이 있어도 버린다 */
const MISSES = 8
let misses = { site: '', n: 0 }
async function cast(ctx: Ctx): Promise<Site> {
  const { bot, memory, log } = ctx
  while (!memory.castSite) {
    ctx.progress()
    const bank = findBank(ctx)
    if (!bank) { await seekLava(ctx); continue }
    const site = await findSite(ctx, bank.stand)
    if (!site) { memory.ban(`bank${bank.pour}`, 600_000); continue }
    memory.castSite = site
    memory.floodPour = null
    log.event('portal', { pos: site.origin }, `용암 호수 곁에 포탈 거푸집을 팜 @ ${site.origin}`)
  }
  const site = memory.castSite
  const plan = castPlan(site)
  const done = (p: Vec3) => at(bot, p)?.name === 'obsidian'
  const made = () => plan.pours.filter((p) => done(p.pos)).length
  const mark = `${site.origin} ${made()}`
  misses = { site: mark, n: misses.site === mark ? misses.n + 1 : 0 }
  if (misses.n >= MISSES) {
    log.event('portal', { pos: site.origin, stand: plan.stand, at: bot.entity.position }, `거푸집에서 진전이 없어 자리를 바꿈 @ ${plan.stand}`)
    memory.ban(`cast${plan.stand}`, 600_000); memory.castSite = null; memory.obsidianPlaced = 0
    throw new SkillFailed('거푸집 자리를 바꿈')
  }
  if (!(await attempt(carve(ctx, plan))) && !plan.pours.some((p) => done(p.pos))) {
    // 설 자리에 닿지 못하는 곳이면 몇 번을 다시 가도 그대로다. 한 번은 다시 해 보고 다른 자리를 고른다
    const key = `cast${plan.stand}`
    if (tried !== key) { tried = key; throw new SkillFailed('거푸집을 파지 못함') }
    log.event('portal', { pos: site.origin, stand: plan.stand, at: bot.entity.position }, `거푸집 자리를 바꿈 @ ${plan.stand}`)
    memory.ban(key, 600_000); memory.castSite = null
    throw new SkillFailed('거푸집 자리를 바꿈')
  }
  for (let fails = 0; plan.pours.some((p) => !done(p.pos));) {
    ctx.check(); ctx.progress()
    const { pos, water } = plan.pours.find((p) => !done(p.pos))!
    const ok = await attempt((async () => {
      if (!isSource(ctx, water, 'water')) await moveWater(ctx, plan, water)
      if (!count(bot, 'lava_bucket')) await fetchLava(ctx, plan)
      await standBy(ctx, plan)
      const wet = () => FACES.some((f) => f.y >= 0 && at(bot, pos.plus(f))?.name === 'water')
      for (let t = 0; t < 40 && !wet(); t++) await ctx.sleep(100)
      if (!wet()) throw new SkillFailed('틀에 물이 흐르지 않음')
      await pour(ctx, 'lava_bucket', pos, () => done(pos) || at(bot, pos)?.name === 'lava')
      for (let t = 0; t < 10 && !done(pos); t++) await ctx.sleep(50)
    })())
    memory.obsidianPlaced = plan.pours.filter((p) => done(p.pos)).length
    if (ok && done(pos)) { fails = 0; log.event('obsidian', { have: memory.obsidianPlaced }, `틀 ${memory.obsidianPlaced}/10`); continue }
    if (++fails >= 5) { memory.castSite = null; memory.obsidianPlaced = 0; throw new SkillFailed('거푸집을 채우지 못함') }
    await carve(ctx, plan)
  }
  // 틀 안에 물이 남아 있으면 불이 붙지 않는다
  await attempt(takeWater(ctx, plan))
  await ctx.sleep(1500)
  memory.waterPoured = false
  memory.castSite = null
  return site
}

/** 덜 파고 덜 메워도 되는 자리를 호숫가 바위 속에서 고른다 */
async function findSite(ctx: Ctx, bank: Vec3): Promise<Site | null> {
  const { bot } = ctx
  const seen = new Map<string, number>()
  const costs = (p: Vec3, kind: 'hollow' | 'wall') => {
    const key = `${kind}${p}`
    let v = seen.get(key)
    if (v === undefined) {
      const b = at(bot, p)
      v = !b || isLiquid(b) ? Infinity : kind === 'wall' ? (isSolid(b) ? 0 : 2)
        : touchesLava(bot, p) ? Infinity : isPassable(b) ? 0 : b.diggable && safeToOpen(ctx, p) ? 1 : Infinity
      seen.set(key, v)
    }
    return v
  }
  let best: Site | null = null, least = Infinity
  for (let y = -2; y <= 3; y++) {
    for (let x = -SITE_RANGE; x <= SITE_RANGE; x++) for (let z = -SITE_RANGE; z <= SITE_RANGE; z++) for (const dir of DIRS) {
      const site = { origin: bank.offset(x, y, z), dir }
      const stand = cell(site, 1, 1, 2)
      if (ctx.memory.banned(`cast${stand}`)) continue
      let cost = stand.distanceTo(bank) * 3
      if (cost >= least) continue
      const plan = castPlan(site)
      for (const p of plan.hollow) if ((cost += costs(p, 'hollow')) >= least) break
      if (cost < least) for (const p of plan.wall) if ((cost += costs(p, 'wall')) >= least) break
      if (cost < least) { best = site; least = cost }
    }
    await ctx.sleep(0)
  }
  return best
}

async function standBy(ctx: Ctx, plan: Cast) {
  const { bot } = ctx
  const s = plan.stand
  // 물과 자갈을 피하다 설 자리를 메워 버리기도 한다. 그 위에서는 아무리 걸어도 들어가지 못한다
  for (const p of [s.offset(0, 1, 0), s]) if (isSolid(at(bot, p)) && inReach(ctx, p)) await attempt(dig(ctx, p))
  if (!feet(bot).equals(s) && !(await attempt(goTo(ctx, new goals.GoalBlock(s.x, s.y, s.z), 4000)))) await tunnelTo(ctx, s, 0, { maxSteps: 12 })
  await centerOn(ctx, s)
}

async function carve(ctx: Ctx, plan: Cast) {
  const { bot } = ctx
  const holes = () => plan.wall.filter((p) => !isSolid(at(bot, p)))
  const solid = () => plan.hollow.filter((p) => isSolid(at(bot, p)) && at(bot, p)!.name !== 'obsidian')
  if (!holes().length && !solid().length) return
  if (fillerCount(bot) < holes().length + 8) await attempt(stockUp(ctx, holes().length + 16))
  // 턱이 먼저 있어야 그 위에 설 수 있다
  const step = plan.stand.offset(0, -1, 0)
  if (!isSolid(at(bot, step))) await attempt(placeFiller(ctx, step))
  await standBy(ctx, plan)
  const eye = plan.stand.offset(0.5, EYE, 0.5)
  for (let pass = 0; pass < 3 && solid().length; pass++) {
    for (const p of solid().sort((a, b) => a.offset(0.5, 0.5, 0.5).distanceTo(eye) - b.offset(0.5, 0.5, 0.5).distanceTo(eye))) {
      if (!feet(bot).equals(plan.stand)) await standBy(ctx, plan)
      await attempt(dig(ctx, p))
      ctx.progress()
    }
  }
  for (let pass = 0; pass < 3 && holes().length; pass++) for (const p of holes()) { await attempt(placeFiller(ctx, p)); ctx.progress() }
  if (solid().length) throw new SkillFailed('거푸집을 다 파지 못함')
}

/** 눈에서 그 칸을 겨눌 점. place면 시선이 그 칸을 지나 뒤의 벽에 닿아야 액체가 그 칸에 놓인다 */
function aim({ bot }: Ctx, p: Vec3, place: boolean): Vec3 | null {
  const eye = bot.entity.position.offset(0, EYE, 0)
  const inside = (q: Vec3) => q.floored().equals(p)
  const marks = [0.5, 0.3, 0.7, 0.15, 0.85]
  for (const u of marks) for (const v of marks) for (const w of marks) {
    const point = p.offset(u, v, w)
    if (!sees(bot, eye, point)) continue
    if (!place) return point
    const way = point.minus(eye).normalize()
    let last = point
    for (let d = 0; d < 1.8 && !isSolid(at(bot, last.floored())); d += 0.05) {
      const next = last.plus(way.scaled(0.05))
      if (isSolid(at(bot, next.floored()))) { if (inside(last) && eye.distanceTo(next) < 4.9) return next; break }
      last = next
    }
  }
  return null
}

async function pour(ctx: Ctx, bucket: string, p: Vec3, done: () => boolean) {
  const point = aim(ctx, p, true)
  if (!point) throw new SkillFailed('부을 칸이 보이지 않음')
  await useBucket(ctx, bucket, point, done)
}

async function takeWater(ctx: Ctx, plan: Cast) {
  const { bot, memory } = ctx
  for (const p of new Set(plan.pours.map((q) => q.water))) {
    if (!isSource(ctx, p, 'water')) continue
    await standBy(ctx, plan)
    const point = aim(ctx, p, false)
    if (!point) throw new SkillFailed('물이 보이지 않음')
    const before = count(bot, 'water_bucket')
    await useBucket(ctx, 'bucket', point, () => count(bot, 'water_bucket') > before)
  }
  memory.floodPour = null
}

async function moveWater(ctx: Ctx, plan: Cast, to: Vec3) {
  const { bot, memory } = ctx
  if (!count(bot, 'water_bucket')) await takeWater(ctx, plan)
  await standBy(ctx, plan)
  // 물 양동이가 비어도 준비물 단계로 되돌아가지 않게 먼저 표시한다
  memory.waterPoured = true
  memory.floodPour = to
  memory.floodStand = plan.stand
  await pour(ctx, 'water_bucket', to, () => at(bot, to)?.name === 'water')
}

/** 빈 양동이마다 용암을 뜬다 */
async function fetchLava(ctx: Ctx, plan: Cast) {
  const { bot, memory } = ctx
  const near = () => {
    const eye = bot.entity.position.offset(0, EYE, 0)
    return findBlocks(ctx, ['lava'], 6, (p) => !memory.banned(`scoop${p}`) && isSource(ctx, p, 'lava') && isAir(at(bot, p.offset(0, 1, 0))) && p.offset(0.5, 0.8, 0.5).distanceTo(eye) < 4.5 && sees(bot, eye, p.offset(0.5, 0.8, 0.5)))[0]
  }
  let chosen: string | undefined
  if (!near()) {
    const bank = findBank(ctx, 1)
    if (!bank) throw new SkillFailed('남은 용암이 없음')
    const s = bank.stand
    // 호수 건너편을 골라 가다 용암 피하기에 끊기면 실패로도 잡히지 않아 몇 분을 되풀이한다. 떠날 때 막아 두고 뜨는 데 성공하면 푼다
    memory.ban(chosen = `bank${bank.pour}`, 60_000)
    if (!(await attempt(goTo(ctx, new goals.GoalBlock(s.x, s.y, s.z), 6000))) && !(await attempt(tunnelTo(ctx, s, 0, { maxSteps: 40 })))) {
      memory.ban(`bank${bank.pour}`, 120_000)
      throw new SkillFailed('용암에 다가가지 못함')
    }
    await centerOn(ctx, s)
    for (const p of [bank.pour.offset(0, 1, 0), bank.pour]) if (isSolid(at(bot, p))) await dig(ctx, p)
    if (!near()) { memory.ban(`bank${bank.pour}`, 120_000); throw new SkillFailed('호숫가에서 용암이 보이지 않음') }
  }
  while (count(bot, 'bucket')) {
    const lava = near()
    if (!lava) break
    const before = count(bot, 'lava_bucket')
    if (!(await attempt(useBucket(ctx, 'bucket', lava.offset(0.5, 0.8, 0.5), () => count(bot, 'lava_bucket') > before)))) memory.ban(`scoop${lava}`, 60_000)
  }
  if (!count(bot, 'lava_bucket')) throw new SkillFailed('용암을 뜨지 못함')
  if (chosen) memory.ban(chosen, 0)
  await standBy(ctx, plan)
}
