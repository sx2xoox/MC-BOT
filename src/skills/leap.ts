import type { Ctx } from '../core/context.ts'
import { setLuring } from './combat.ts'
import { count, equipWeapon } from './inventory.ts'
import { centerOn } from './move.ts'
import { smokeNear } from './smoke.ts'
import { at, DIRS, feet, HARMFUL, isLiquid, isPassable, isSolid } from './world.ts'
import type { Vec3 } from 'vec3'

const MAX_LEAP = 60
/**
 * 높은 기둥에서 물 양동이를 믿고 뛰어내린다. 한 칸씩 캐며 내려오면 곡괭이가 없을 때 한 칸에 몇 초씩 걸려,
 * 그동안 브레스와 드래곤에게 그대로 맞는다. 뛰어내릴 데가 없으면 false.
 */
export async function leap(ctx: Ctx, prefer?: Vec3): Promise<boolean> {
  const { bot } = ctx
  if (!bot.entity.onGround || !count(bot, 'water_bucket')) return false
  const from = feet(bot)
  const dirs = prefer ? [prefer, ...DIRS.filter((d) => !d.equals(prefer))] : DIRS
  const way = dirs.find((d) => {
    // 한 칸 옆부터 세 칸 앞까지, 어디로 떨어져도 단단한 땅이라야 한다
    for (let n = 1; n <= 3; n++) {
      const c = from.plus(d.scaled(n))
      if (![0, 1].every((y) => isPassable(at(bot, c.offset(0, y, 0)))) || smokeNear(bot, c)) return false
      const k = Array.from({ length: MAX_LEAP }, (_, i) => i + 1).find((i) => { const b = at(bot, c.offset(0, -i, 0)); return isSolid(b) || isLiquid(b) })
      const floor = k && at(bot, c.offset(0, -k, 0))
      if (!k || k < 4 || !floor || isLiquid(floor) || HARMFUL.has(floor.name)) return false
    }
    return true
  })
  if (!way) return false
  await centerOn(ctx, from)
  await bot.look(Math.atan2(-way.x, -way.z), 0, true)
  bot.setControlState('forward', true)
  try {
    for (let t = 0; t < 40 && bot.entity.position.y > from.y - 0.1; t++) await ctx.sleep(25)
  } finally { bot.clearControlStates() }
  for (let t = 0; t < 120 && !bot.entity.onGround && !bot.entity.isInWater; t++) { ctx.progress(); await ctx.sleep(50) }
  setLuring(0) // 땅에 내려왔으면 엔더맨 팔이 닿는다. 물을 퍼 담는 1.5초 사이에도 세 대를 맞는다
  for (let t = 0; t < 30 && !count(bot, 'water_bucket'); t++) await ctx.sleep(50)
  await equipWeapon(ctx)
  return feet(bot).y < from.y
}
