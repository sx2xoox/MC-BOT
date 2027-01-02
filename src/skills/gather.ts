import type { Bot } from 'mineflayer'
import type { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { COAL_ORES, DIAMOND_ORES, IRON_ORES, STONE_BLOCKS } from '../core/items.ts'
import { stoneCount } from '../core/planner.ts'
import { dig, inReach, pickup, safeToOpen } from './blocks.ts'
import { isHostile } from './combat.ts'
import { count, dropJunk, snapshot } from './inventory.ts'
import { distance, goNear, goals, goTo, standable } from './move.ts'
import { sink, tunnelAlong, tunnelTo } from './tunnel.ts'
import { DIRS, FACES, at, exposed, feet, isAir, isLiquid, isNight, reachesSky } from './world.ts'

/** 가까운 순으로 블록 위치를 찾는다. */
export function findBlocks(ctx: Ctx, names: string[], radius: number, accept: (p: Vec3) => boolean = () => true, limit = 128): Vec3[] {
  const { bot, memory } = ctx
  const ids = names.map((n) => bot.registry.blocksByName[n]?.id).filter((i) => i !== undefined)
  const origin = bot.entity.position.clone()
  return bot.findBlocks({ matching: ids, maxDistance: radius, count: limit })
    .filter((p) => !memory.banned(p) && accept(p))
    .sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin))
}

/** 하나를 캐는 데 이보다 오래 걸렸으면 길이 막힌 것이다 */
const STALLED_MS = 8000

/** 지상 블록 하나를 collectblock으로 캐고 줍는다. */
export async function collect(ctx: Ctx, pos: Vec3, timeoutMs = 25_000) {
  const block = at(ctx.bot, pos)
  if (!block) throw new SkillFailed('블록이 로드되지 않음')
  const began = Date.now()
  try {
    // 손이 닿으면 제자리에서 캔다. collectblock은 옆에 두고도 물속으로 돌아가는 길을 고르곤 한다
    if (inReach(ctx, pos) && exposed(ctx.bot, pos) && standable(ctx.bot, feet(ctx.bot))) {
      await dig(ctx, pos)
      await attempt(pickup(ctx, 4, undefined, 2500))
      return
    }
    ctx.bot.pathfinder.setMovements(ctx.moves.travel)
    ctx.bot.pathfinder.thinkTimeout = 2000
    await ctx.guard(ctx.bot.collectBlock.collect(block), timeoutMs, `${block.name} 채집`)
  } catch (err) {
    // 가다가 끼여 끊긴 것은 실패로 잡히지 않는다. 내버려 두면 같은 것을 또 골라 같은 자리에 끼인다
    if (err instanceof SkillFailed || Date.now() - began > STALLED_MS) ctx.memory.ban(pos)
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

/** 광석마다 캐러 나선 시각들 */
const picked = new Map<string, number[]>()
const MAX_PICKS = 4, PICK_WINDOW = 120_000

/** 광맥 하나를 통째로 캔다. */
export async function mineVein(ctx: Ctx, start: Vec3, stop: () => boolean = () => false) {
  const { bot, memory } = ctx
  const name = at(bot, start)?.name ?? ''
  // 다가가다 익사 회피 같은 일로 매번 끊기면 실패로 잡히지 않아 같은 광석으로 끝없이 돌아간다
  const key = String(start), before = (picked.get(key) ?? []).filter((t) => Date.now() - t < PICK_WINDOW)
  if (before.length >= MAX_PICKS) { picked.delete(key); memory.ban(start, 600_000); return 0 }
  picked.set(key, [...before, Date.now()])
  const names = [IRON_ORES, COAL_ORES, DIAMOND_ORES].find((g) => g.includes(name)) ?? [name]
  let mined = 0
  for (const p of vein(ctx, start, names)) {
    if (stop()) break
    if (names === COAL_ORES && count(bot, 'coal') >= MAX_COAL) break
    if (!names.includes(at(bot, p)?.name ?? '')) continue
    if (!safeToOpen(ctx, p)) { memory.ban(p, 600_000); continue }
    if (!(await attempt(approachAndDig(ctx, p)))) { memory.ban(p); continue }
    mined++
    await pickup(ctx, 4, undefined, 3000)
  }
  if (mined) { await ctx.sleep(200); await pickup(ctx, 8, (n) => /raw_|coal|diamond|gold_nugget/.test(n)) }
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
/** 마른 땅에 서서 캘 수 있는가. 물속으로만 닿는 절벽 돌을 고르면 물에 들어갔다 나오기를 되풀이한다. */
const hasDryFooting = (bot: Bot, p: Vec3) => FACES.filter((f) => f.y >= 0).some((f) => isAir(at(bot, p.plus(f))) &&
  [0, -1].some((y) => { const c = p.plus(f).offset(0, y, 0); return standable(bot, c) && !isLiquid(at(bot, c)) }))

export async function gatherStone(ctx: Ctx, target: number) {
  const { bot, memory } = ctx
  const enough = () => stoneCount(snapshot(bot)) >= target
  for (let fails = 0; !enough() && fails < 4;) {
    if (isNight(bot) || !reachesSky(bot)) break
    const p = findBlocks(ctx, STONE_BLOCKS, 40, (q) => !memory.dangerous(q) && hasDryFooting(bot, q) && safeToOpen(ctx, q) && Math.abs(q.y - bot.entity.position.y) < 20)[0]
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
/** 다이아는 깊을수록 많지만 -55 아래 동굴은 용암으로 차 있어 그 바로 위에서 판다 (1.17 이하는 바닥이 0) */
export const diamondDepth = (bot: Bot) => ((bot.game as { minY?: number }).minY ?? 0) < 0 ? -53 : 12
/** 이 거리 안에 스컬크 비명체가 있으면 워든이 나올 수 있어 피한다 */
export const SCULK_RADIUS = 20
/** 던전 스포너는 이 거리 안에 사람이 오면 몹을 네 마리씩 만든다 */
const SPAWNER_RADIUS = 16
const ORE_RADIUS = 48
const MAX_COAL = 16
const NIGHT_ORE_TOP = 56

/** 광석 가까이에 적이 이만큼 모여 있으면 노리지 않는다. 철 흉갑과 방패로도 셋에게 둘러싸이면 6초 만에 죽는다 */
const CROWD = 3
const CROWD_RADIUS = 12

/** 비명체가 보이면 고대 도시 반대쪽으로 파게 방향을 돌리고, 피해야 할 칸인지 알려 주는 함수를 돌려준다. */
export function steerFromSculk(ctx: Ctx): (p: Vec3) => boolean {
  const { bot, memory } = ctx
  const shriekers = findBlocks(ctx, ['sculk_shrieker'], 40)
  if (shriekers[0]) {
    const away = bot.entity.position.minus(shriekers[0])
    memory.mineHeading = DIRS.reduce((best, d, i) => (d.dot(away) > DIRS[best].dot(away) ? i : best), 0)
    ctx.log.event('sculk', { pos: shriekers[0] }, `스컬크 비명체 ${Math.round(distance(bot, shriekers[0]))}칸, 멀어지는 쪽으로 이동`)
  }
  return (p) => shriekers.some((q) => q.distanceTo(p) < SCULK_RADIUS)
}

/** 원하는 광석을 한 번 찾아 캔다: 노출 광석 → depth 높이까지 계단 굴착 → 가지치기 굴착 */
export async function huntOre(ctx: Ctx, names: string[], done: () => boolean, depth = IRON_Y) {
  const { bot, config, memory } = ctx
  await dropJunk(ctx)
  const night = isNight(bot)
  const nearSculk = steerFromSculk(ctx)
  const spawners = findBlocks(ctx, ['spawner'], ORE_RADIUS)
  const foes = Object.values(bot.entities).filter((e) => isHostile(e) && e.isValid)
  const crowded = (p: Vec3) => foes.filter((e) => e.position.distanceTo(p) < CROWD_RADIUS).length >= CROWD
  const reachable = (p: Vec3) => {
    if (crowded(p)) return false
    if (memory.dangerous(p) || nearSculk(p) || spawners.some((q) => q.distanceTo(p) < SPAWNER_RADIUS)) return false
    if (!config.mineHiddenOres && !exposed(bot, p)) return false
    // 밤에는 지상으로 올라가지 않는다. 지표 근처 광석을 노리면 천장을 뚫고 나왔다가 다시 숨기를 되풀이한다
    return !night || p.y < Math.min(bot.entity.position.y + 4, NIGHT_ORE_TOP)
  }
  const ore = findBlocks(ctx, names, ORE_RADIUS, reachable)[0]
  if (ore) {
    const label = at(bot, ore)?.name
    ctx.log.event('ore', { name: label, pos: ore, dist: Math.round(distance(bot, ore)) }, `${label} 발견 (${Math.round(distance(bot, ore))}칸)`)
    if (await approachOre(ctx, ore, night)) { await mineVein(ctx, ore); return }
    ctx.memory.ban(ore)
    return
  }
  // 노출된 광석이 없음 → 목표 높이까지 내려가 파면서 새로 드러나는 광석을 찾는다
  // 내려가는 동안 곁에 드러나는 것이 있으면 거기서 멈춰 캔다. 밑이 굴이나 물로 막히면 몇 칸만 계단으로 비켜 다시 곧장 내려간다
  const seen = () => findBlocks(ctx, names, 6, reachable, 8)[0]
  const sunk = await sink(ctx, depth, () => done() || !!seen())
  const beside = sunk ? seen() : undefined
  if (beside) await mineVein(ctx, beside)
  if (done()) return
  const falling = ctx.config.route === 'speedrun' && feet(bot).y > depth + 6
  let steps = 0
  await tunnelAlong(ctx, 24, () => (feet(bot).y > depth + 1 ? -1 : feet(bot).y < depth - 4 ? 1 : 0), async () => {
    const near = seen()
    if (near) await mineVein(ctx, near)
    return done() || (falling && ++steps >= 3)
  })
}

export async function approachOre(ctx: Ctx, ore: Vec3, undergroundOnly: boolean): Promise<boolean> {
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
