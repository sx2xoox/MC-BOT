import type { Bot } from 'mineflayer'
import { attempt, type Ctx } from '../core/context.ts'
import { goals, goTo } from './move.ts'
import { runStraight } from './run.ts'
import { at, DIRS, feet, isPassable } from './world.ts'

/** 드래곤의 연기는 반지름 3에서 7까지 점점 퍼지며 1초에 6씩 깎는다. 지금 반지름은 메타데이터 8번에 있다 */
const SMOKE_RADIUS = 3, SMOKE_MARGIN = 1.5
export const smokeNear = (bot: Bot, p: { x: number; z: number }) => Object.values(bot.entities).some((e) => {
  if (!e.isValid || !/^(area_effect_cloud|dragon_fireball)$/.test(e.name ?? '')) return false
  const radius = e.name === 'area_effect_cloud' ? Number((e.metadata as unknown[])?.[8] ?? SMOKE_RADIUS) : SMOKE_RADIUS
  return Math.hypot(e.position.x - p.x, e.position.z - p.z) < radius + SMOKE_MARGIN
})

/** 연기 밖으로 곧장 뛰어나간다. 가운데서 먼 쪽부터 트인 방향을 찾는다. */
export async function escapeSmoke(ctx: Ctx) {
  const { bot } = ctx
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
