import type { Bot } from 'mineflayer'
import { meta } from '../core/compat.ts'
import { Vec3 } from 'vec3'
import { attempt, type Ctx } from '../core/context.ts'
import { dig, placeFiller } from './blocks.ts'
import { pickFood } from './eat.ts'
import { count, fillerCount } from './inventory.ts'
import { goals, goTo } from './move.ts'
import { runStraight } from './run.ts'
import { at, DIRS, feet, isPassable, isSolid } from './world.ts'

/** 드래곤의 연기는 반지름 3에서 7까지 점점 퍼지며 1초에 6씩 깎는다. 지금 반지름은 메타데이터 8번에 있다 */
const SMOKE_RADIUS = 3, SMOKE_MARGIN = 1.5
/** 연기의 높이는 반 칸이라 그 위에 올라서 있으면 닿지 않는다 */
const SMOKE_HEIGHT = 0.5
const cloudsAt = (bot: Bot, p: { x: number; z: number }) => Object.values(bot.entities).filter((e) => {
  if (!e.isValid || !/^(area_effect_cloud|dragon_fireball)$/.test(e.name ?? '')) return false
  const radius = e.name === 'area_effect_cloud' ? Number(meta(e, 8) ?? SMOKE_RADIUS) : SMOKE_RADIUS
  return Math.hypot(e.position.x - p.x, e.position.z - p.z) < radius + SMOKE_MARGIN
})
/** 그 자리에 연기가 깔렸거나 곧 깔리는가. 높이는 따지지 않는다 */
export const smokeNear = (bot: Bot, p: { x: number; z: number }) => cloudsAt(bot, p).length > 0
/** 지금 몸이 연기에 닿는가. 블록을 밟고 그 위에 올라서 있으면 아니다 */
export const inSmoke = (bot: Bot) => cloudsAt(bot, bot.entity.position).some((e) => e.name !== 'area_effect_cloud' || touches(bot, e))
/** 이미 깔린 연기만 친다. 날아가는 불덩이는 높이 떠 있을 수도 있다 */
export const choking = (bot: Bot) => cloudsAt(bot, bot.entity.position).some((e) => e.name === 'area_effect_cloud' && touches(bot, e))
// 굴속에 있으면 머리 위의 연기는 닿지 않는다
const covers = (e: { position: Vec3 }, y: number) => y < e.position.y + SMOKE_HEIGHT + 0.1 && y + 1.8 > e.position.y
const touches = (bot: Bot, e: { position: Vec3 }) => covers(e, bot.entity.position.y)
/** 발밑에 몇 칸을 쌓으면 어느 연기에도 닿지 않는가. 불덩이가 기둥에 맞으면 높은 데도 연기가 깔리므로, 마구 오르면 그 속으로 들어간다 */
export const liftOver = (clouds: { position: Vec3 }[], y: number, max = 3): number | undefined =>
  Array.from({ length: max + 1 }, (_, k) => k).find((k) => !clouds.some((e) => covers(e, y + k)))

/** 발밑에 블록을 놓아 연기 위로 올라선다. 밖으로 달아나는 데는 2초 넘게 걸려 그사이 두세 번 맞지만, 이것은 반 초면 된다. */
async function rise(ctx: Ctx): Promise<boolean> {
  const { bot } = ctx
  const lift = () => liftOver(cloudsAt(bot, bot.entity.position).filter((e) => e.name === 'area_effect_cloud'), feet(bot).y)
  for (let n = 0; n < 5; n++) {
    const up = lift()
    if (up === undefined) return false
    if (!up) break
    const cell = feet(bot)
    if (fillerCount(bot) < 1) return false
    // 굴속이면 한 칸 올라설 만큼만 천장을 튼다
    if (!isPassable(at(bot, cell.offset(0, 2, 0))) && !(await attempt(dig(ctx, cell.offset(0, 2, 0))))) return false
    bot.setControlState('jump', true)
    try {
      for (let t = 0; t < 30 && bot.entity.position.y < cell.y + 1.02; t++) await ctx.sleep(25)
      if (feet(bot).x !== cell.x || feet(bot).z !== cell.z) continue // 밀려났으면 새 자리에서 다시 쌓는다
      await attempt(placeFiller(ctx, cell))
    } finally { bot.setControlState('jump', false) }
    for (let t = 0; t < 12 && !bot.entity.onGround; t++) await ctx.sleep(25)
  }
  return !choking(bot) // 날아오는 다음 불덩이는 떨어진 뒤에 다시 본다
}

const BURST_HP = 17, WORN_HP = 13, FAR = 14
/**
 * 기둥 위에서 연기 밖으로 뛰어내려 달린다. 걷히기를 기다리면 다음 불덩이가 또 와서 기둥만 높아지며 2분씩 선다.
 * 연기 가장자리를 1초쯤 지나므로 한 번은 맞을 셈을 한다. 내려설 바닥이 이어진 쪽이 없으면 false
 */
export async function burst(ctx: Ctx): Promise<boolean> {
  const { bot } = ctx
  const here = bot.entity.position.clone(), y = feet(bot).y
  const deepest = count(bot, 'water_bucket') ? 20 : bot.health >= 19 ? 8 : 4
  // 나을 길이 없으면 더 기다려 봐야 체력이 차지 않는다
  const mends = bot.food >= 18 || !!pickFood(bot)
  if (bot.health < (mends ? BURST_HP : WORN_HP) || !bot.entity.onGround || inSmoke(bot)) return false
  const floor = (x: number, z: number) => {
    for (let d = -1; d <= deepest; d++) {
      const c = new Vec3(Math.floor(x), y - d, Math.floor(z))
      if (isSolid(at(bot, c.offset(0, -1, 0)))) return [0, 1].every((k) => isPassable(at(bot, c.offset(0, k, 0)))) ? y - d : undefined
    }
    return undefined
  }
  /** 이 방향으로 몇 칸을 가야 연기를 벗어나는가 */
  const way = (a: number) => {
    for (let n = 1, last = y; n <= FAR; n++) {
      const x = here.x + Math.cos(a) * n, z = here.z + Math.sin(a) * n, f = floor(x, z)
      if (f === undefined || f > last + 1 || !isPassable(at(bot, new Vec3(Math.floor(x), last + 2, Math.floor(z))))) return
      last = f
      if (n >= 3 && !smokeNear(bot, { x, z })) return Math.hypot(x, z) < 12 ? undefined : n
    }
  }
  const best = Array.from({ length: 16 }, (_, k) => (k * Math.PI) / 8).flatMap((a) => { const n = way(a); return n === undefined ? [] : [{ a, n }] }).sort((p, q) => p.n - q.n)[0]
  if (!best) return false
  if (process.env.DEBUG_BOT) console.debug(`  · 연기 밖으로 뛰어내림 ${best.n}칸`)
  const to = here.offset(Math.cos(best.a) * (best.n + 1), 0, Math.sin(best.a) * (best.n + 1))
  bot.pathfinder.setGoal(null)
  bot.setControlState('sneak', false)
  try {
    for (let t = 0; t < 90 && Math.hypot(to.x - bot.entity.position.x, to.z - bot.entity.position.z) > 1; t++) {
      await bot.lookAt(new Vec3(to.x, bot.entity.position.y + EYE, to.z), true)
      bot.setControlState('forward', true); bot.setControlState('sprint', true); bot.setControlState('jump', true)
      await ctx.sleep(50)
    }
  } finally { bot.clearControlStates() }
  return !smokeNear(bot, bot.entity.position)
}
const EYE = 1.62

/** 연기에서 벗어난다. 블록이 있으면 그 자리에서 올라서고, 없거나 run이면 가운데서 먼 쪽부터 트인 방향으로 뛰어나간다. */
export async function escapeSmoke(ctx: Ctx, run = false) {
  const { bot } = ctx
  // 떨어지는 중이면 발이 닿고 나서
  for (let t = 0; t < 60 && !bot.entity.onGround && !bot.entity.isInWater; t++) await ctx.sleep(25)
  const y = feet(bot).y
  const risen = !run && await rise(ctx)
  if (process.env.DEBUG_BOT) console.debug(`  · 연기 ${cloudsAt(bot, bot.entity.position).map((e) => `${e.name} 높이 ${e.position.y.toFixed(1)}`).join(', ')}: ${y} → ${bot.entity.position.y.toFixed(1)} ${risen ? '올라섬' : '달아남'}`)
  if (risen) return
  const here = bot.entity.position.clone()
  const cloud = Object.values(bot.entities).filter((e) => e.isValid && /^(area_effect_cloud|dragon_fireball)$/.test(e.name ?? '')).sort((a, b) => a.position.distanceTo(here) - b.position.distanceTo(here))[0]
  if (!cloud) return
  const away = Math.atan2(here.z - cloud.position.z, here.x - cloud.position.x)
  const ways = [0, 0.7, -0.7, 1.4, -1.4, 2.1, -2.1, Math.PI].map((t) => here.offset(Math.cos(away + t) * 11, 0, Math.sin(away + t) * 11))
  for (const to of ways) {
    // 섬 한가운데의 분수 쪽은 드래곤이 내려앉는 데다
    if (smokeNear(bot, to) || Math.hypot(to.x, to.z) < 11) continue
    if (await runStraight(ctx, to, 1600, 2) > 3) return
  }
  // 사방이 막힌 구덩이면 뚫고라도 나간다
  if (DIRS.some((d) => [0, 1].every((y) => isPassable(at(bot, feet(bot).plus(d).offset(0, y, 0)))))) return
  const out = ways.find((to) => !smokeNear(bot, to) && Math.hypot(to.x, to.z) >= 11)
  if (out) await attempt(goTo(ctx, new goals.GoalNearXZ(out.x, out.z, 2), 5000))
}
