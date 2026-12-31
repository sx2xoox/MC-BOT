import type { Bot } from 'mineflayer'
import type { Entity } from 'prismarine-entity'
import type { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { dig, pickup, placeFiller, safeToOpen } from './blocks.ts'
import { attacked, canHeal, defend, incoming, lowHp, swingMs, visible } from './combat.ts'
import { equipWeapon, hasShield } from './inventory.ts'
import { centerOn, goals, goTo } from './move.ts'
import { tunnelTo } from './tunnel.ts'
import { DIRS, FACES, at, clearLine, feet, HARMFUL, isAir, isPassable, isSolid, touchesLava } from './world.ts'

/** 앞만 뚫린 벽감. 모든 공격이 정면에서만 오므로 방패 하나로 다 막힌다. */
export interface Post { cell: Vec3; dir: Vec3 }

const up = (p: Vec3) => p.offset(0, 1, 0)
/** 벽감에서 정면 두 칸을 뺀 나머지 벽·바닥·천장 */
export function shellOf({ cell, dir }: Post): Vec3[] {
  const front = [cell.plus(dir), up(cell).plus(dir)].map(String)
  return [cell, up(cell)].flatMap((c) => FACES.map((f) => c.plus(f)))
    .filter((p) => !p.equals(cell) && !p.equals(up(cell)) && !front.includes(String(p)))
}
export const atPost = (bot: Bot, post: Post | null) => !!post && feet(bot).equals(post.cell)
/** 벽감으로 들어가는 중이면 도중에 멈춰 막지 않고 그대로 들어가는 편이 덜 맞는다 */
export const holding = (bot: Bot, post: Post | null) => atPost(bot, post) || (!!post && entering && bot.health > lowHp(bot))
let entering = false

/** 스포너가 보이고, 새로 쌓을 벽이 적은 자리를 고른다. 스포너는 가로 4칸 안에 낳으므로 그 거리에 붙는다. */
export function findPost(ctx: Ctx, spawner: Vec3): Post | null {
  const { bot, memory } = ctx
  let best: Post | null = null, bestCost = Infinity
  for (let x = -5; x <= 5; x++) for (let y = -1; y <= 1; y++) for (let z = -5; z <= 5; z++) for (const dir of DIRS) {
    const cell = spawner.offset(x, y, z)
    const away = Math.hypot(x, z)
    if (away < 2 || away > 5.5 || memory.banned(cell)) continue
    const front = cell.plus(dir)
    if (![front, up(front)].every((p) => isPassable(at(bot, p)))) continue
    const toward = spawner.minus(cell).dot(dir)
    if (toward < 1.5) continue // 스포너를 마주 봐야 나오는 것이 정면에 온다
    if (![cell, up(cell)].every((p) => isPassable(at(bot, p)) || (isSolid(at(bot, p)) && safeToOpen(ctx, p)))) continue
    if ([cell, up(cell), front].some((p) => touchesLava(bot, p))) continue
    if (!clearLine(bot, up(front).offset(0.5, 0.5, 0.5), spawner.offset(0.5, 0.5, 0.5).minus(dir.scaled(0.7)))) continue
    const cost = shellOf({ cell, dir }).filter((p) => !isSolid(at(bot, p))).length * 2 + Math.abs(away - 3)
    if (cost < bestCost) { best = { cell, dir }; bestCost = cost }
  }
  return best
}

/** 벽감까지 가서 정면을 뺀 틈을 막는다. */
export async function takePost(ctx: Ctx, post: Post) {
  const { bot } = ctx
  const { cell } = post
  if (!feet(bot).equals(cell)) {
    entering = feet(bot).distanceTo(cell) < 10
    try {
      if (!(await attempt(goTo(ctx, new goals.GoalBlock(cell.x, cell.y, cell.z), 12_000)))) await tunnelTo(ctx, cell, 0, { maxSteps: 60 })
    } finally { entering = false }
  }
  await attempt(centerOn(ctx, cell))
  for (let pass = 0; pass < 2; pass++) for (const p of shellOf(post)) if (!isSolid(at(bot, p))) await attempt(placeFiller(ctx, p))
  if (!feet(bot).equals(cell)) throw new SkillFailed('벽감에 들어가지 못함')
}

const blazes = (bot: Bot, range: number) => Object.values(bot.entities)
  .filter((e) => e.name === 'blaze' && e.isValid && e.position.distanceTo(bot.entity.position) < range && visible(bot, e))
  .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))

const REACH = 3.3
const QUIET_MS = 4000
const SALLY_MAX = 2

/**
 * 벽감에서 방패를 들고 버티며 손 닿는 블레이즈만 때린다. until이 참이 되거나 시간이 다 되면 끝낸다.
 * 체력이 낮아지면 앞을 막고 나을 때까지 기다렸다가 다시 연다.
 */
export async function holdPost(ctx: Ctx, post: Post, until: () => boolean, maxMs: number) {
  const { bot } = ctx
  const front = post.cell.plus(post.dir)
  const ahead = up(front).offset(0.5, 0.3, 0.5)
  let lastHit = 0
  let quietSince = Date.now()
  let shielding = false
  const shield = (on: boolean) => {
    if (on === shielding || (on && !hasShield(bot))) return
    if (on) bot.activateItem(true); else bot.deactivateItem()
    shielding = on
  }
  await equipWeapon(ctx)
  try {
    for (const end = Date.now() + maxMs; Date.now() < end && !until();) {
      ctx.check()
      ctx.progress()
      if (!feet(bot).equals(post.cell)) return
      if (bot.health <= lowHp(bot)) { shield(false); for (const p of [front, up(front)]) await attempt(placeFiller(ctx, p)); return }
      for (const p of [up(front), front]) {
        const b = at(bot, p)
        if (isSolid(b)) { shield(false); await attempt(dig(ctx, p)); await equipWeapon(ctx) }
        else if (b && HARMFUL.has(b.name) && b.name.endsWith('fire')) await attempt(ctx.guard(bot.dig(b, true), 1000, '불 끄기'))
      }
      const shot = incoming(bot)
      const foe: Entity | undefined = blazes(bot, 16)[0]
      const near = foe && foe.position.offset(0, 0.9, 0).distanceTo(bot.entity.position.offset(0, 1.62, 0)) < REACH + 0.3
      const ready = Date.now() - lastHit >= swingMs(bot)
      if (near || shot) quietSince = Date.now()
      if (near && ready && (!shot || shot.close > 5)) {
        shield(false)
        await bot.lookAt(foe.position.offset(0, 1, 0), true)
        bot.attack(foe)
        lastHit = Date.now()
        attacked.set(foe.id, lastHit)
      } else {
        shield(true)
        await bot.lookAt(shot?.at ?? foe?.position.offset(0, 1, 0) ?? ahead, true)
      }
      // 위협이 뜸할 때만 나가서 막대를 줍고 돌아온다
      if (!shot && dropsNear(bot) && blazes(bot, 10).length <= 1) { shield(false); await collect(ctx, post) }
      // 멀찍이 떠 있는 블레이즈는 다가오지 않는다. 한둘뿐이면 나가서 잡고, 돌아오는 것은 다음 차례에 한다
      if (Date.now() - quietSince > QUIET_MS && bot.health >= 16 && canHeal(bot) && blazes(bot, 14).length <= SALLY_MAX) {
        const target = bot.nearestEntity((e) => e.name === 'blaze' && Math.abs(e.position.y - bot.entity.position.y) < 6 && e.position.distanceTo(bot.entity.position) < 18)
        if (target) { shield(false); await sally(ctx, target); return }
      }
      await ctx.sleep(50)
    }
  } finally {
    shield(false)
    bot.clearControlStates()
  }
}

/** 가려진 블레이즈가 보이는 곳까지 다가간다. 마주치면 싸움은 적 대응이 맡는다. */
async function sally(ctx: Ctx, target: Entity) {
  const { x, y, z } = target.position.floored()
  await attempt(goTo(ctx, new goals.GoalNear(x, y, z, 2), 8000))
  if (visible(ctx.bot, target)) await defend(ctx)
}

const isRod = (e: Entity) => e.name === 'item' && e.getDroppedItem()?.name === 'blaze_rod'
const dropsNear = (bot: Bot) => Object.values(bot.entities).some((e) => isRod(e) && e.position.distanceTo(bot.entity.position) < 7 && Math.abs(e.position.y - bot.entity.position.y) < 3 && !isAir(at(bot, e.position.floored().offset(0, -1, 0))))

async function collect(ctx: Ctx, post: Post) {
  await attempt(pickup(ctx, 7, (n) => n === 'blaze_rod', 4000, 'combat'))
  const { x, y, z } = post.cell
  await attempt(goTo(ctx, new goals.GoalBlock(x, y, z), 5000, 'combat'))
  await attempt(centerOn(ctx, post.cell))
  await equipWeapon(ctx)
}
