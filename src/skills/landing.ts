import type { Bot } from 'mineflayer'
import { Vec3 } from 'vec3'
import { swapToHand } from './clicks.ts'
import { at, dimensionOf, feet, isLiquid, isSolid } from './world.ts'

/** 이보다 덜 떨어지면 그냥 맞는다 */
const MIN_FALL = 6
/** 서버는 눈에서 4.5칸까지 양동이를 받아 준다 */
const REACH = 4.4, EYE = 1.62
const HOTBAR = 36

/** 물을 부으려고 떨어지는 중이면 그 시각. 이때 다른 일이 손에 든 것을 바꾸면 물을 붓지 못한다 */
const catching = new WeakMap<Bot, number>()
export const isCatching = (bot: Bot) => Date.now() - (catching.get(bot) ?? 0) < 200

/** cell에 부어 둔 물을 퍼 담게 맡긴다. 하던 일이 끊겨도 틱마다 이어서 퍼 담으므로 물을 잃지 않는다 */
export const scoopLater = (bot: Bot, cell: Vec3) => { adopted.set(bot, cell) }
const adopted = new WeakMap<Bot, Vec3>()

interface Landing { spot: Vec3; ticks: number }
/** 지금 속도로 떨어지면 어느 블록 윗면에 몇 틱 뒤 닿는가 */
export function predictLanding(solid: (p: Vec3) => boolean, from: Vec3, velocity: Vec3, maxTicks = 80): Landing | undefined {
  const p = from.clone(), v = velocity.clone()
  for (let ticks = 1; ticks <= maxTicks; ticks++) {
    const next = p.plus(v)
    for (let y = Math.floor(p.y); y >= Math.floor(next.y); y--) {
      const cell = new Vec3(Math.floor(next.x), y - 1, Math.floor(next.z))
      if (v.y < 0 && next.y <= y && solid(cell)) return { spot: cell, ticks }
    }
    p.x = next.x; p.y = next.y; p.z = next.z
    v.x *= 0.91; v.z *= 0.91; v.y = (v.y - 0.08) * 0.98
  }
}

/**
 * 높은 데서 떨어지면 닿기 직전에 발밑에 물을 부어 받고, 부은 물은 다시 퍼 담는다.
 * 드래곤 날개에 맞으면 열 칸 넘게 떠오르는데, 그 낙하가 엔드에서 죽는 가장 큰 까닭이다.
 * 몇 틱 안에 끝나야 하므로 인터럽트를 거치지 않고 물리 틱에서 바로 한다.
 */
export function attachWaterLanding(bot: Bot, note: (fell: number) => void): () => void {
  let peak = -Infinity
  let swapped = 0
  let poured: { cell: Vec3; at: number; tries: number } | null = null
  // 빈 양동이가 여럿일 수 있으므로 손에 바로 들 수 있는 칸에서 찾는다
  const slotOf = (name: string) => bot.inventory.slots.slice(HOTBAR, HOTBAR + 9).findIndex((i) => i?.name === name)
  const use = (name: string, target: Vec3) => {
    const slot = slotOf(name)
    if (slot < 0) return false
    bot.setQuickBarSlot(slot)
    const d = target.minus(bot.entity.position.offset(0, EYE, 0))
    const deg = 180 / Math.PI
    bot._client.write('use_item', { hand: 0, sequence: (bot as unknown as { _nextSequence(): number })._nextSequence(), rotation: { x: Math.atan2(-d.x, d.z) * deg, y: Math.atan2(-d.y, Math.hypot(d.x, d.z)) * deg } })
    return true
  }
  const tick = () => {
    const e = bot.entity
    if (!e) return
    const left = adopted.get(bot)
    if (left) { adopted.delete(bot); poured = { cell: left, at: Date.now() - 150, tries: 0 } }
    if (poured) return scoop()
    if (e.onGround || isLiquid(at(bot, feet(bot)))) { peak = e.position.y; return }
    peak = Math.max(peak, e.position.y)
    if (e.velocity.y > -0.5 || dimensionOf(bot) === 'the_nether' || !bot.inventory.items().some((i) => i.name === 'water_bucket')) return
    const land = predictLanding((p) => isSolid(at(bot, p)), e.position, e.velocity)
    const top = land?.spot.offset(0.5, 1, 0.5)
    if (!top || peak - top.y < MIN_FALL) return
    catching.set(bot, Date.now())
    const slot = slotOf('water_bucket')
    if (slot < 0) {
      const inside = bot.inventory.items().find((i) => i.name === 'water_bucket')!
      if (Date.now() - swapped > 300) { swapped = Date.now(); swapToHand(bot, inside.slot) }
      return
    }
    bot.setQuickBarSlot(slot)
    // 이번 틱의 위치가 서버에 간 다음에 부어야 손이 닿는다
    setImmediate(() => {
      if (poured || !bot.entity || top.distanceTo(bot.entity.position.offset(0, EYE, 0)) > REACH) return
      if (use('water_bucket', top)) { poured = { cell: land!.spot.offset(0, 1, 0), at: Date.now(), tries: 0 }; note(peak - top.y) }
    })
  }
  const scoop = () => {
    if (!poured || Date.now() - poured.at < 150 + poured.tries * 300) return
    const gone = at(bot, poured.cell)?.name !== 'water' && poured.tries > 0
    const inside = bot.inventory.items().find((i) => i.name === 'bucket')
    if (gone || (!inside && slotOf('bucket') < 0) || ++poured.tries > 8) { poured = null; peak = bot.entity.position.y; return }
    if (slotOf('bucket') < 0) { swapToHand(bot, inside!.slot); return }
    use('bucket', poured.cell.offset(0.5, 0.5, 0.5))
  }
  bot.on('physicsTick', tick)
  return () => { bot.removeListener('physicsTick', tick) }
}
