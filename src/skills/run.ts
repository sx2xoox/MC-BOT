import type { Bot } from 'mineflayer'
import { Vec3 } from 'vec3'
import type { Ctx } from '../core/context.ts'
import { HARMFUL, at, isLava, isLiquid, isPassable, isSolid } from './world.ts'

const MAX_DROP = 3
const STALL_MS = 1500, DETOUR_MS = 5000
/** 막히면 이만큼씩 비켜 본다. 한쪽으로 돌기 시작하면 한동안 그쪽부터 본다 */
const TURNS = [0.45, 0.9, 1.35, 1.8]
const SIDE_MS = 2000

/** 몇 칸 앞을 보고 곧장 나아가도 되는지, 뛰어야 하는지를 정한다. */
function ahead(bot: Bot, dir: Vec3): 'go' | 'jump' | `막힘 ${string}` {
  const p = bot.entity.position
  const swimming = bot.entity.isInWater
  let y = Math.floor(p.y + 0.01), jump = swimming
  // 헤엄칠 때는 수면 높이에서 본다. 물속의 비탈은 벽이 아니다
  if (swimming) for (let n = 0; n < 6 && isLiquid(at(bot, new Vec3(Math.floor(p.x), y + 1, Math.floor(p.z)))); n++) y++
  for (let k = 1; k <= (swimming ? 2 : 4); k++) {
    const c = new Vec3(Math.floor(p.x + dir.x * k * 0.9), y, Math.floor(p.z + dir.z * k * 0.9))
    if (!at(bot, c)) return '막힘 모르는 칸'
    // 몸이 모서리에 걸리지 않게 어깨너비만큼 옆도 본다
    if (k <= 2) for (const s of [0.35, -0.35]) {
      const e = new Vec3(Math.floor(p.x + dir.x * k * 0.9 - dir.z * s), y, Math.floor(p.z + dir.z * k * 0.9 + dir.x * s))
      if (e.equals(c) || !isSolid(at(bot, e))) { if (!e.equals(c) && isSolid(at(bot, e.offset(0, 1, 0)))) return '막힘 모서리'; continue }
      if (!isPassable(at(bot, e.offset(0, 1, 0))) || !isPassable(at(bot, e.offset(0, 2, 0)))) return '막힘 모서리'
      jump = true
    }
    if (isSolid(at(bot, c))) {
      // 한 칸 턱은 뛰어오르고, 그보다 높으면 길찾기에 맡긴다
      if (!isPassable(at(bot, c.offset(0, 1, 0))) || !isPassable(at(bot, c.offset(0, 2, 0)))) return '막힘 두 칸 벽'
      if (k <= 2) jump = true
      y++
      continue
    }
    if (!isPassable(at(bot, c.offset(0, 1, 0)))) return '막힘 머리 위'
    let drop = 0
    while (drop <= MAX_DROP && !isSolid(at(bot, c.offset(0, -1 - drop, 0))) && !isLiquid(at(bot, c.offset(0, -1 - drop, 0))) && !isLiquid(at(bot, c))) drop++
    if (drop > MAX_DROP) return '막힘 낭떠러지'
    const floor = at(bot, c.offset(0, -1 - drop, 0))
    if (isLava(floor) || isLava(at(bot, c)) || HARMFUL.has(floor?.name ?? '') || HARMFUL.has(at(bot, c)?.name ?? '')) return '막힘 위험'
    y -= drop
  }
  return jump ? 'jump' : 'go'
}

/**
 * 길을 셈하지 않고 target 쪽으로 곧장 달리고 헤엄친다. 길찾기는 물에서 1초에 한 칸도 못 간다.
 * 벽·낭떠러지·용암은 옆으로 비켜 가고, 비킬 데가 없거나 제자리걸음이면 멈춘다. 나아간 거리를 돌려준다.
 */
export async function runStraight(ctx: Ctx, target: Vec3, maxMs = 20_000, within = 3, stop?: () => boolean): Promise<number> {
  const { bot } = ctx
  const from = bot.entity.position.clone()
  const left = () => Math.hypot(target.x - bot.entity.position.x, target.z - bot.entity.position.z)
  let best = left(), bestAt = Date.now()
  const start = best
  let why = '', side = 1, sideUntil = 0, detouring = false
  bot.pathfinder.setGoal(null)
  try {
    for (const end = Date.now() + maxMs; Date.now() < end && left() > within;) {
      ctx.check()
      if (stop?.()) { why = '그만'; break }
      const p = bot.entity.position
      const way = Math.atan2(target.z - p.z, target.x - p.x)
      const turns = [0, ...TURNS.map((t) => t * side), ...TURNS.map((t) => -t * side)]
      let d = new Vec3(0, 0, 0), move: ReturnType<typeof ahead> = '막힘 '
      for (const t of turns) {
        d = new Vec3(Math.cos(way + t), 0, Math.sin(way + t))
        move = ahead(bot, d)
        if (t === 0 && move.startsWith('막힘')) { why = move; if (Date.now() > sideUntil) side = -side }
        if (move.startsWith('막힘')) continue
        if (t) { side = Math.sign(t); sideUntil = Date.now() + SIDE_MS; detouring = true }
        break
      }
      if (move.startsWith('막힘') && (bot.entity.onGround || bot.entity.isInWater)) break
      if (move.startsWith('막힘')) { await ctx.sleep(40); continue }
      await bot.look(Math.atan2(-d.x, -d.z), 0, true)
      bot.setControlState('forward', true)
      bot.setControlState('sprint', !bot.entity.isInWater)
      bot.setControlState('jump', move === 'jump')
      if (left() < best - 0.5) { best = left(); bestAt = Date.now(); detouring = false; ctx.progress() }
      else if (Date.now() - bestAt > (detouring ? DETOUR_MS : STALL_MS)) { why = '제자리'; break }
      await ctx.sleep(40)
    }
  } finally { bot.clearControlStates() }
  if (process.env.DEBUG_BOT) console.debug(`  · 곧장 ${from.floored()} → ${bot.entity.position.floored()} (${Math.round(start - left())}칸) ${why}`)
  return start - left()
}
