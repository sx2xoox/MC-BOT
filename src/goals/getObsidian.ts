import type { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { PORTAL_OBSIDIAN } from '../core/planner.ts'
import { dig, inReach, pickup, placeFiller, safeToOpen } from '../skills/blocks.ts'
import { fillBucket, isSource, pourWater } from '../skills/bucket.ts'
import { diamondDepth, findBlocks, SCULK_RADIUS, steerFromSculk } from '../skills/gather.ts'
import { count, dropJunk } from '../skills/inventory.ts'
import { goals, goTo, holdPosition, nearestStandable, swimTo } from '../skills/move.ts'
import { tunnelAlong, tunnelTo } from '../skills/tunnel.ts'
import { DIRS, FACES, HARMFUL, at, feet, isAir, isLava, isLiquid, isPassable, isSolid, touchesLava } from '../skills/world.ts'

/** 이보다 작은 용암 웅덩이는 한 번 부어도 흑요석이 모자란다 */
const MIN_POOL = 8
const LAVA_RECALL = 160

/** 용암 호숫가에 물을 부어 굳힌 뒤 흑요석을 캔다. 물을 틀어 둔 채 캐야 아래층 용암도 굳고 떨어진 흑요석이 타지 않는다. */
export async function getObsidian(ctx: Ctx) {
  const { bot, memory } = ctx
  const enough = () => count(bot, 'obsidian') + memory.obsidianPlaced >= PORTAL_OBSIDIAN
  for (let misses = 0; !enough();) {
    await dropJunk(ctx) // 가방이 차 있으면 캔 흑요석을 줍지 못한다
    if (!count(bot, (n) => n === 'diamond_pickaxe' || n === 'netherite_pickaxe')) throw new SkillFailed('다이아 곡괭이 없음')
    const block = nextObsidian(ctx)
    if (block) {
      if (!(await attempt(mineObsidian(ctx, block)))) { memory.ban(block, 60_000); misses++ }
      if (misses >= 8) throw new SkillFailed('흑요석에 접근하지 못함')
      continue
    }
    memory.waterPoured = false
    // 부어 둔 물을 도로 떠야 다음 용암에 또 쓸 수 있다. 못 뜨면 준비물 단계가 새 물을 찾는다
    if (!count(bot, 'water_bucket') && !(await attempt(fillBucket(ctx)) && count(bot, 'water_bucket'))) return
    const bank = findBank(ctx)
    if (bank) {
      if (!(await attempt(flood(ctx, bank)))) memory.ban(`bank${bank.pour}`, 300_000)
      continue
    }
    const seen = memory.knownLava(bot.entity.position)
    if (seen && Math.hypot(seen.x - bot.entity.position.x, seen.z - bot.entity.position.z) < LAVA_RECALL) {
      ctx.log.event('lava', { pos: seen }, `전에 본 용암으로 이동 @ ${seen}`)
      const from = bot.entity.position.clone()
      memory.ban(seen, 600_000) // 한 번 가 봤으면 같은 곳으로 되돌아가지 않는다
      await attempt(tunnelTo(ctx, seen.offset(0, 1, 0), 4, { maxSteps: 220, onStep: () => !!findBank(ctx) }))
      if (bot.entity.position.distanceTo(from) < 5) memory.ban(seen, 60_000) // 출발도 못 했으면 잠시 뒤 다시 해 본다
      continue
    }
    steerFromSculk(ctx)
    const depth = diamondDepth(bot)
    await tunnelAlong(ctx, 24, () => (feet(bot).y > depth + 1 ? -1 : feet(bot).y < depth - 1 ? 1 : 0), () => !!findBank(ctx))
  }
  // 용암가를 떠날 때 물이 있어야 불이 붙어도 끌 수 있다
  if (memory.waterPoured && !count(bot, 'water_bucket')) await attempt(fillBucket(ctx))
}

/** 물에 잠겨 있어 안전하게 캘 수 있는 가장 가까운 흑요석 */
function nextObsidian(ctx: Ctx): Vec3 | undefined {
  const { bot } = ctx
  return findBlocks(ctx, ['obsidian'], 12, (p) =>
    p.distanceTo(bot.entity.position) < 8 && FACES.some((f) => f.y >= 0 && at(bot, p.plus(f))?.name === 'water') &&
    !DIRS.some((d) => isLava(at(bot, p.plus(d)))))[0]
}

async function mineObsidian(ctx: Ctx, p: Vec3) {
  const { bot, memory } = ctx
  // 길찾기가 물길에 발판을 놓으면 물이 끊기므로, 여기서는 블록을 놓지 않는 이동만 쓴다('combat')
  // 머리가 물에 잠기면 5배 느려지므로 물을 부은 마른 자리로 돌아가서 캔다
  const submerged = () => isLiquid(at(bot, bot.entity.position.offset(0, 1.62, 0).floored()))
  if (memory.floodStand && (submerged() || !inReach(ctx, p))) await attempt(goTo(ctx, new goals.GoalBlock(memory.floodStand.x, memory.floodStand.y, memory.floodStand.z), 8000, 'combat'))
  const dry = submerged() && nearestStandable(bot, 8)
  if (dry) await swimTo(ctx, dry)
  for (const mode of ['combat', 'travel'] as const) { // 막혀 있으면 어쩔 수 없이 파거나 놓으며 간다
    if (!inReach(ctx, p)) await attempt(goTo(ctx, new goals.GoalNear(p.x, p.y, p.z, 2), 10_000, mode))
  }
  if (!inReach(ctx, p)) throw new SkillFailed('흑요석에 손이 닿지 않음')
  bot.clearControlStates() // 길찾기가 물에서 누르던 점프가 남아 있으면 계속 떠 있게 된다
  // 물살에 떠 있는 채로 캐기 시작하면 공중 채굴로 계산돼 5배 느리다
  const release = holdPosition(bot)
  try {
    for (let i = 0; i < 40 && !bot.entity.onGround; i++) await ctx.sleep(50)
    await dig(ctx, p)
  } finally { release() }
  await ctx.sleep(100)
  if (at(bot, p)?.name === 'obsidian') throw new SkillFailed('서버가 채굴을 받아들이지 않음')
  // 구덩이에 빠지면 머리가 잠겨 다음 채굴이 5배 느려지므로 바로 메운다. 떨어진 아이템은 위로 밀려 나온다
  await attempt(placeFiller(ctx, p))
  await ctx.sleep(300)
  // 떨어진 흑요석은 물살을 타고 떠내려가므로 넓게 찾는다
  await openCeiling(ctx)
  await pickup(ctx, 9, (n) => n === 'obsidian', 5000, 'combat')
  const have = count(bot, 'obsidian')
  ctx.log.event('obsidian', { have }, `흑요석 ${have}/${PORTAL_OBSIDIAN}`)
}

/** 흑요석이 천장이 한 칸인 틈으로 떠내려가면 들어갈 수 없으므로, 거기까지 가는 길의 머리 높이를 튼다. */
async function openCeiling(ctx: Ctx) {
  const { bot } = ctx
  const drop = Object.values(bot.entities).find((e) => e.name === 'item' && e.getDroppedItem()?.name === 'obsidian' && e.position.distanceTo(bot.entity.position) < 6)
  if (!drop) return
  const from = feet(bot).offset(0.5, 0, 0.5)
  const way = drop.position.minus(from)
  way.y = 0
  const steps = Math.ceil(way.norm() * 2)
  for (let i = 0; i <= steps; i++) {
    const p = from.plus(way.scaled(i / Math.max(1, steps))).floored().offset(0, 1, 0)
    if (isSolid(at(bot, p)) && !touchesLava(bot, p) && inReach(ctx, p)) await attempt(dig(ctx, p))
  }
}

interface Bank { stand: Vec3; pour: Vec3 }

/** 용암 호숫가에서 물을 부을 칸과 그 뒤에 설 칸 */
function findBank(ctx: Ctx): Bank | undefined {
  const { bot, memory } = ctx
  const surface = findBlocks(ctx, ['lava'], 40, (p) => isSource(ctx, p, 'lava') && isAir(at(bot, p.offset(0, 1, 0))), 600)
  const shriekers = surface.length ? findBlocks(ctx, ['sculk_shrieker'], 40) : []
  const key = new Set(surface.map(String))
  const floorOk = (p: Vec3) => { const b = at(bot, p); return isSolid(b) && !HARMFUL.has(b!.name) && !/sand|gravel/.test(b!.name) }
  const open = (p: Vec3) => isPassable(at(bot, p)) || safeToOpen(ctx, p)
  for (const lava of surface) {
    if (memory.dangerous(lava) || shriekers.some((q) => q.distanceTo(lava) < SCULK_RADIUS)) continue
    for (const d of DIRS) {
      const pour = lava.minus(d).offset(0, 1, 0)
      const stand = pour.minus(d)
      if (memory.banned(`bank${pour}`)) continue
      if (![pour, stand].every((c) => floorOk(c.offset(0, -1, 0)) && open(c) && open(c.offset(0, 1, 0)))) continue
      let size = 0
      for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) if (key.has(String(lava.offset(x, 0, z)))) size++
      if (size >= MIN_POOL) return { stand, pour }
    }
  }
}

async function flood(ctx: Ctx, { stand, pour }: Bank) {
  const { bot, memory } = ctx
  if (!feet(bot).equals(stand) && !(await attempt(goTo(ctx, new goals.GoalBlock(stand.x, stand.y, stand.z), 40_000)))) {
    await tunnelTo(ctx, stand, 0, { maxSteps: 90 })
  }
  for (const c of [pour.offset(0, 1, 0), pour]) if (!isLiquid(at(bot, c))) await dig(ctx, c)
  // 붓는 순간 물 양동이가 없어지므로, 준비물 단계로 되돌아가지 않게 먼저 표시한다
  memory.waterPoured = true
  memory.floodStand = stand
  await pourWater(ctx, pour)
  ctx.log.event('obsidian', { pos: pour }, '용암에 물을 부음')
  ctx.progress()
  await ctx.sleep(3000) // 물이 7칸까지 퍼지는 시간
}
