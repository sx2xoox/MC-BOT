import type { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { COAL_ORES, IRON_ORES, STONE_BLOCKS } from '../core/items.ts'
import { stoneCount } from '../core/planner.ts'
import { dig, inReach, pickup, safeToOpen } from './blocks.ts'
import { count, dropJunk, snapshot } from './inventory.ts'
import { distance, goNear, goals, goTo } from './move.ts'
import { tunnelAlong, tunnelTo } from './tunnel.ts'
import { FACES, at, exposed, feet, isNight, reachesSky } from './world.ts'

/** 가까운 순으로 블록 위치를 찾는다. */
export function findBlocks(ctx: Ctx, names: string[], radius: number, accept: (p: Vec3) => boolean = () => true, limit = 128): Vec3[] {
  const { bot, memory } = ctx
  const ids = names.map((n) => bot.registry.blocksByName[n]?.id).filter((i) => i !== undefined)
  const origin = bot.entity.position.clone()
  return bot.findBlocks({ matching: ids, maxDistance: radius, count: limit })
    .filter((p) => !memory.banned(p) && accept(p))
    .sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin))
}

/** 지상 블록 하나를 collectblock으로 캐고 줍는다. */
export async function collect(ctx: Ctx, pos: Vec3, timeoutMs = 25_000) {
  const block = at(ctx.bot, pos)
  if (!block) throw new SkillFailed('블록이 로드되지 않음')
  try {
    ctx.bot.pathfinder.setMovements(ctx.moves.travel)
    ctx.bot.pathfinder.thinkTimeout = 2000
    await ctx.guard(ctx.bot.collectBlock.collect(block), timeoutMs, `${block.name} 채집`)
  } catch (err) {
    if (err instanceof SkillFailed) ctx.memory.ban(pos)
    throw err
  }
}

/** 붙어 있는 같은 종류 광석을 전부 찾는다(대각선 포함). */
function vein(ctx: Ctx, start: Vec3, names: string[]): Vec3[] {
  const found = [start]
  const seen = new Set([start.toString()])
  for (let i = 0; i < found.length && found.length < 24; i++) {
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
      const p = found[i].offset(x, y, z)
      if (seen.has(p.toString())) continue
      seen.add(p.toString())
      if (names.includes(at(ctx.bot, p)?.name ?? '')) found.push(p)
    }
  }
  return found
}

/** 광맥 하나를 통째로 캔다. */
export async function mineVein(ctx: Ctx, start: Vec3) {
  const { bot, memory } = ctx
  const name = at(bot, start)?.name ?? ''
  const names = [IRON_ORES, COAL_ORES].find((g) => g.includes(name)) ?? [name]
  let mined = 0
  for (const p of vein(ctx, start, names)) {
    if (names === COAL_ORES && count(bot, 'coal') >= MAX_COAL) break
    if (!names.includes(at(bot, p)?.name ?? '')) continue
    if (!safeToOpen(ctx, p)) { memory.ban(p, 600_000); continue }
    if (!(await attempt(approachAndDig(ctx, p)))) { memory.ban(p); continue }
    mined++
    await pickup(ctx, 4, undefined, 3000)
  }
  if (mined) { await ctx.sleep(200); await pickup(ctx, 8, (n) => /raw_|coal/.test(n)) }
  return mined
}

async function approachAndDig(ctx: Ctx, p: Vec3) {
  // 벽 너머로도 서버는 캐기를 허용하지만, 드롭을 못 줍게 되므로 노출면이 있는 쪽까지 다가간다
  if (!inReach(ctx, p) || !exposed(ctx.bot, p)) {
    if (!(await attempt(goNear(ctx, p, 2, 15_000)))) await tunnelTo(ctx, p, 2, { maxSteps: 12 })
  }
  if (!inReach(ctx, p)) throw new SkillFailed('광석에 손이 닿지 않음')
  await dig(ctx, p)
}

/** 돌을 target개까지 모은다. 노출된 돌이 없거나 밤이면 발밑으로 계단을 판다. */
export async function gatherStone(ctx: Ctx, target: number) {
  const { bot, memory } = ctx
  const enough = () => stoneCount(snapshot(bot)) >= target
  for (let fails = 0; !enough() && fails < 4;) {
    if (isNight(bot) || !reachesSky(bot)) break
    const p = findBlocks(ctx, STONE_BLOCKS, 40, (q) => !memory.dangerous(q) && exposed(bot, q) && safeToOpen(ctx, q) && Math.abs(q.y - bot.entity.position.y) < 20)[0]
    if (!p || distance(bot, p) > 36) break
    if (!(await attempt(collect(ctx, p)))) fails++
  }
  if (enough()) return
  await tunnelAlong(ctx, 60, () => (feet(bot).y > 20 ? -1 : 0), async () => {
    // 계단 옆 벽까지 캐서 이동량을 줄인다
    const f = feet(bot)
    for (const d of FACES.filter((v) => v.y === 0)) {
      for (const p of [f.plus(d), f.plus(d).offset(0, 1, 0)]) {
        if (enough()) return true
        if (STONE_BLOCKS.includes(at(bot, p)?.name ?? '') && safeToOpen(ctx, p)) { await attempt(dig(ctx, p)); await attempt(pickup(ctx, 3, undefined, 1500)) }
      }
    }
    return enough()
  })
  if (!enough()) { memory.mineHeading = (memory.mineHeading + 1) % 4; throw new SkillFailed('돌을 충분히 못 모음') }
}

/** 1.18+ 지형에서 철 밀도가 가장 높은 높이 */
const IRON_Y = 16
const ORE_RADIUS = 48
const MAX_COAL = 16

/** 원하는 광석을 한 번 찾아 캔다: 노출 광석 → 철이 많은 높이까지 계단 굴착 → 가지치기 굴착 */
export async function huntOre(ctx: Ctx, names: string[], done: () => boolean) {
  const { bot, config, memory } = ctx
  await dropJunk(ctx)
  const night = isNight(bot)
  const reachable = (p: Vec3) => {
    if (memory.dangerous(p)) return false
    if (!config.mineHiddenOres && !exposed(bot, p)) return false
    return !night || p.y < bot.entity.position.y + 4 // 밤에는 지상으로 올라가지 않는다
  }
  const ore = findBlocks(ctx, names, ORE_RADIUS, reachable)[0]
  if (ore) {
    const label = at(bot, ore)?.name
    ctx.log.event('ore', { name: label, pos: ore, dist: Math.round(distance(bot, ore)) }, `${label} 발견 (${Math.round(distance(bot, ore))}칸)`)
    if (await approachOre(ctx, ore, night)) { await mineVein(ctx, ore); return }
    ctx.memory.ban(ore)
    return
  }
  // 노출된 광석이 없음 → 파면서 새로 드러나는 광석을 찾는다
  await tunnelAlong(ctx, 24, () => (feet(bot).y > IRON_Y + 1 ? -1 : feet(bot).y < IRON_Y - 4 ? 1 : 0), async () => {
    const near = findBlocks(ctx, names, 6, reachable, 8)[0]
    if (near) await mineVein(ctx, near)
    return done()
  })
}

async function approachOre(ctx: Ctx, ore: Vec3, undergroundOnly: boolean): Promise<boolean> {
  const { bot } = ctx
  if (inReach(ctx, ore)) return true
  // 방금 몹에게 밀린 곳이면 동굴로 걸어 나가지 않고 벽을 뚫고 간다
  const walk = (!undergroundOnly || !reachesSky(bot)) && !ctx.memory.dangerous(bot.entity.position, 10)
  if (walk) {
    if (await attempt(goTo(ctx, new goals.GoalNear(ore.x, ore.y, ore.z, 2), 40_000))) return true
  }
  return attempt(tunnelTo(ctx, ore, 2, { maxSteps: 90 }))
}

export const oreNames = (needIron: boolean, needCoal: boolean) => [...(needIron ? IRON_ORES : []), ...(needCoal ? COAL_ORES : [])]
