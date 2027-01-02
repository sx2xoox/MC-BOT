import { attempt, type Ctx } from '../core/context.ts'
import { setLuring } from './combat.ts'
import { count, equipWeapon } from './inventory.ts'
import { centerOn, goals, goTo, setLeaping } from './move.ts'
import { smokeNear } from './smoke.ts'
import { at, DIRS, feet, HARMFUL, isLiquid, isPassable, isSolid } from './world.ts'
import type { Vec3 } from 'vec3'

const MAX_LEAP = 60
const bucketed = (ctx: Ctx) => count(ctx.bot, 'water_bucket') > 0
/** from에서 way로 걸어 나가면 살아서 내려서는가. 한 칸 옆부터 세 칸 앞까지, 어디로 떨어져도 단단한 땅(물 양동이로 받음)이나 깊은 물이라야 한다 */
function canLeap(ctx: Ctx, from: Vec3, way: Vec3): boolean {
  const { bot } = ctx
  for (let n = 1; n <= 3; n++) {
    const c = from.plus(way.scaled(n))
    if (![0, 1].every((y) => isPassable(at(bot, c.offset(0, y, 0)))) || smokeNear(bot, c)) return false
    const k = Array.from({ length: MAX_LEAP }, (_, i) => i + 1).find((i) => { const b = at(bot, c.offset(0, -i, 0)); return isSolid(b) || isLiquid(b) })
    if (!k || k < 4) return false
    const floor = at(bot, c.offset(0, -k, 0))!
    const deep = [0, 1, 2].every((i) => at(bot, c.offset(0, -k - i, 0))?.name === 'water')
    if (!deep && (!bucketed(ctx) || isLiquid(floor) || HARMFUL.has(floor.name))) return false
  }
  return true
}

/**
 * 높은 기둥에서 물 양동이를 믿고 뛰어내린다. 한 칸씩 캐며 내려오면 곡괭이가 없을 때 한 칸에 몇 초씩 걸려,
 * 그동안 브레스와 드래곤에게 그대로 맞는다. 뛰어내릴 데가 없으면 false.
 */
export async function leap(ctx: Ctx, prefer?: Vec3): Promise<boolean> {
  const { bot } = ctx
  if (!bot.entity.onGround) return false
  const from = feet(bot), had = bucketed(ctx)
  const way = (prefer ? [prefer, ...DIRS.filter((d) => !d.equals(prefer))] : DIRS).find((d) => canLeap(ctx, from, d))
  if (!way) return false
  await centerOn(ctx, from)
  await bot.look(Math.atan2(-way.x, -way.z), 0, true)
  setLeaping(true)
  bot.setControlState('sneak', false)
  bot.setControlState('forward', true)
  try {
    for (let t = 0; t < 40 && bot.entity.position.y > from.y - 0.1; t++) await ctx.sleep(25)
  } finally { setLeaping(false); bot.clearControlStates() }
  for (let t = 0; t < 120 && !bot.entity.onGround && !bot.entity.isInWater; t++) { ctx.progress(); await ctx.sleep(50) }
  setLuring(0) // 땅에 내려왔으면 엔더맨 팔이 닿는다. 물을 퍼 담는 1.5초 사이에도 세 대를 맞는다
  for (let t = 0; t < 30 && had && !bucketed(ctx); t++) await ctx.sleep(50)
  await equipWeapon(ctx)
  return feet(bot).y < from.y
}

/** 딛고 다닐 수 있는 칸이 이보다 적으면 허공에 뜬 발판이다 */
const PERCH_CELLS = 40
/** 네더에서 나온 포탈은 바다 위 허공에 흑요석 발판만 깔린 채 뜨기도 한다. 길찾기로는 내려갈 길이 없으므로 가장자리로 가서 뛰어내린다 */
export async function offPerch(ctx: Ctx): Promise<boolean> {
  const { bot } = ctx
  const open = (p: Vec3) => [0, 1].every((y) => isPassable(at(bot, p.offset(0, y, 0))))
  const cells = [feet(bot)], seen = new Set(cells.map(String))
  for (let i = 0; i < cells.length; i++) {
    if (cells.length > PERCH_CELLS) return false
    for (const d of DIRS) {
      const next = [1, 0, -1, -2, -3].map((y) => cells[i].plus(d).offset(0, y, 0)).find((p) => open(p) && isSolid(at(bot, p.offset(0, -1, 0))))
      if (next && !seen.has(String(next))) { seen.add(String(next)); cells.push(next) }
    }
  }
  for (const c of cells) for (const d of DIRS) {
    if (!canLeap(ctx, c, d)) continue
    if (!feet(bot).equals(c) && !(await attempt(goTo(ctx, new goals.GoalBlock(c.x, c.y, c.z), 6000)))) break
    ctx.log.event('leap', { pos: c }, `허공에 뜬 발판에서 뛰어내림 @ ${c}`)
    if (await leap(ctx, d)) return true
  }
  return false
}
