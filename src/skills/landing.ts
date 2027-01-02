import type { Bot } from 'mineflayer'
import { Vec3 } from 'vec3'
import { FILLER_BLOCKS } from '../core/items.ts'
import { swapToHand } from './clicks.ts'
import { at, dimensionOf, feet, isLava, isLiquid, isSolid } from './world.ts'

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

type RawPlace = { _genericPlace(b: unknown, face: Vec3, o: object): Promise<unknown>; _updateBlockState(p: Vec3, state: number): void }
const isFiller = (name?: string) => FILLER_BLOCKS.includes(name ?? '') && name !== 'soul_sand'
const PLACE_REACH = 4.8

interface Landing { spot: Vec3; ticks: number }
const CORNERS = [[0, 0], [0.3, 0.3], [0.3, -0.3], [-0.3, 0.3], [-0.3, -0.3]]
/** 지금 속도로 떨어지면 어느 블록 윗면에 몇 틱 뒤 닿는가. push는 공중에서도 누르고 있는 걸음이 틱마다 더하는 속도다 */
export function predictLanding(solid: (p: Vec3) => boolean, from: Vec3, velocity: Vec3, maxTicks = 80, push = { x: 0, z: 0 }): Landing | undefined {
  const p = from.clone(), v = velocity.clone()
  for (let ticks = 1; ticks <= maxTicks; ticks++) {
    v.x += push.x; v.z += push.z
    const next = p.plus(v)
    for (let y = Math.floor(p.y); v.y < 0 && y >= Math.floor(next.y); y--) {
      if (next.y > y) continue
      for (const [dx, dz] of CORNERS) {
        // 몸 모서리만 걸쳐도 거기 선다. 위가 막힌 칸은 디딜 곳이 아니라 옆의 벽이다
        const cell = new Vec3(Math.floor(next.x + dx), y - 1, Math.floor(next.z + dz))
        if (solid(cell) && !(dx && solid(cell.offset(0, 1, 0)))) return { spot: cell, ticks }
      }
    }
    p.x = next.x; p.y = next.y; p.z = next.z
    v.x *= 0.91; v.z *= 0.91; v.y = (v.y - 0.08) * 0.98
  }
}
function airPush(bot: Bot): { x: number; z: number } {
  const a = (Number(bot.getControlState('forward')) - Number(bot.getControlState('back'))) * (bot.getControlState('sprint') ? 0.0255 : 0.0196)
  return { x: -Math.sin(bot.entity.yaw) * a, z: -Math.cos(bot.entity.yaw) * a }
}

/**
 * 높은 데서 떨어지면 닿기 직전에 발밑에 물을 부어 받고, 부은 물은 다시 퍼 담는다.
 * 드래곤 날개에 맞으면 열 칸 넘게 떠오르는데, 그 낙하가 엔드에서 죽는 가장 큰 까닭이다.
 * 몇 틱 안에 끝나야 하므로 인터럽트를 거치지 않고 물리 틱에서 바로 한다.
 */
export function attachWaterLanding(bot: Bot, note: (fell: number, on: string) => void): () => void {
  let peak = -Infinity
  let swapped = 0
  let poured: { cell: Vec3; at: number; tries: number } | null = null
  // 빈 양동이가 여럿일 수 있으므로 손에 바로 들 수 있는 칸에서 찾는다
  const slotOf = (name: string) => bot.inventory.slots.slice(HOTBAR, HOTBAR + 9).findIndex((i) => i?.name === name)
  let pending: (() => void) | null = null
  const use = (name: string, target: Vec3, eye = bot.entity.position.offset(0, EYE, 0)) => {
    const slot = slotOf(name)
    if (slot < 0) return false
    bot.setQuickBarSlot(slot)
    const d = target.minus(eye)
    const deg = 180 / Math.PI
    const rotation = { x: Math.atan2(-d.x, d.z) * deg, y: Math.atan2(-d.y, Math.hypot(d.x, d.z)) * deg }
    // 1.21 전에는 쓰는 패킷에 시선이 실리지 않아 서버가 마지막으로 받은 시선대로 붓는다
    if (!bot.registry.version['>=']('1.21')) bot._client.write('look', { yaw: rotation.x, pitch: rotation.y, onGround: false })
    bot._client.write('use_item', { hand: 0, sequence: (bot as unknown as { _nextSequence(): number })._nextSequence(), rotation })
    return true
  }
  const tick = () => {
    const e = bot.entity
    if (!e) return
    pending?.()
    const left = adopted.get(bot)
    if (left) { adopted.delete(bot); poured = { cell: left, at: Date.now() - 150, tries: 0 } }
    if (poured) return scoop()
    if (e.onGround || isLiquid(at(bot, feet(bot)))) { peak = e.position.y; return }
    peak = Math.max(peak, e.position.y)
    if (e.velocity.y > -0.5 || dimensionOf(bot) === 'the_nether' || !bot.inventory.items().some((i) => i.name === 'water_bucket')) return
    const land = predictLanding((p) => isSolid(at(bot, p)), e.position, e.velocity, 80, airPush(bot))
    const top = land?.spot.offset(0.5, 1, 0.5)
    if (!top || peak - top.y < MIN_FALL) return
    catching.set(bot, Date.now())
    const slot = slotOf('water_bucket')
    if (slot < 0) {
      const inside = bot.inventory.items().find((i) => i.name === 'water_bucket')!
      if (Date.now() - swapped > 300) { swapped = Date.now(); swapToHand(bot, inside.slot) }
      return
    }
    // 나뭇잎·계단·반 블록에 부은 물은 그 위가 아니라 속에 들어가 몸을 받지 못한다. 블록을 하나 얹고 그 위에 붓는다
    const soaks = 'waterlogged' in (at(bot, land!.spot)?.getProperties() ?? {})
    const pad = soaks ? bot.inventory.slots.slice(HOTBAR, HOTBAR + 9).findIndex((i) => isFiller(i?.name)) : -1
    if (soaks && pad < 0) {
      const inside = bot.inventory.items().find((i) => isFiller(i.name))
      if (inside && Date.now() - swapped > 300) { swapped = Date.now(); swapToHand(bot, inside.slot) }
    }
    if (pad < 0) bot.setQuickBarSlot(slot)
    // 이번 틱의 위치가 서버에 간 다음에 부어야 손이 닿는다. 밀린 틱을 몰아서 처리할 때는 다음 틱이 먼저 올 수 있으므로,
    // 그때는 그 틱의 위치를 보내기 전에 붓는다
    const body = e.position.clone(), eye = body.offset(0, EYE, 0), fell = peak
    pending = () => {
      pending = null
      if (poured || !bot.entity) return
      if (pad >= 0) {
        if (top.distanceTo(eye) > PLACE_REACH || body.y < top.y + 1.05) return
        bot.setQuickBarSlot(pad)
        void (bot as unknown as RawPlace)._genericPlace({ position: land!.spot }, new Vec3(0, 1, 0), { forceLook: 'ignore' }).catch(() => {})
        top.y += 1
      } else if (top.distanceTo(eye) > REACH) return
      if (use('water_bucket', top, eye)) { poured = { cell: top.floored(), at: Date.now(), tries: 0 }; note(fell - top.y, at(bot, land!.spot)?.name ?? '') }
    }
    const job = pending
    setImmediate(() => { if (pending === job) job() })
  }
  const source = (p: Vec3) => { const b = at(bot, p); return b?.name === 'water' && b.metadata === 0 }
  const strayWater = (c: Vec3) => {
    const found: Vec3[] = []
    for (let x = -2; x <= 2; x++) for (let y = -2; y <= 2; y++) for (let z = -2; z <= 2; z++) if (source(c.offset(x, y, z))) found.push(c.offset(x, y, z))
    return found.length <= 2 ? found[0] : undefined // 원래 있던 물웅덩이와 헷갈리지 않는다
  }
  const scoop = () => {
    if (!poured || Date.now() - poured.at < 150 + poured.tries * 300) return
    // 부은 물이 옆 칸에 들어가기도 한다. 그냥 두면 물을 잃고, 흐르는 물에 발이 묶여 브레스도 못 피한다
    if (!source(poured.cell)) poured.cell = strayWater(poured.cell) ?? poured.cell
    const gone = !source(poured.cell) && poured.tries > 0
    const inside = bot.inventory.items().find((i) => i.name === 'bucket')
    if (gone || (!inside && slotOf('bucket') < 0) || ++poured.tries > 8) { poured = null; peak = bot.entity.position.y; return }
    if (slotOf('bucket') < 0) { swapToHand(bot, inside!.slot); return }
    use('bucket', poured.cell.offset(0.5, 0.5, 0.5))
  }
  bot.on('physicsTick', tick)
  return () => { bot.removeListener('physicsTick', tick) }
}

const SPAN = 3
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
/** 단단한 벽에서 cell까지 같은 높이로 이어 놓을 칸들. 앞의 것부터 놓는다. 벽이 SPAN칸 안에 없으면 undefined */
export function bridgeTo(solid: (p: Vec3) => boolean, free: (p: Vec3) => boolean, cell: Vec3): { on: Vec3; cell: Vec3 }[] | undefined {
  let edge = [{ cell, rest: [] as Vec3[] }]
  const seen = new Set([String(cell)])
  for (let n = 1; n <= SPAN && edge.length; n++) {
    for (const { cell: c, rest } of edge) {
      const on = [...SIDES, new Vec3(0, -1, 0)].map((d) => c.plus(d)).find(solid)
      if (on) { let last = on; return [c, ...rest].map((q) => { const step = { on: last, cell: q }; last = q; return step }) }
    }
    edge = edge.flatMap(({ cell: c, rest }) => SIDES.map((d) => ({ cell: c.plus(d), rest: [c, ...rest] })))
      .filter(({ cell: c }) => free(c) && !seen.has(String(c)) && !!seen.add(String(c)))
  }
}

/** 이만큼 남기지 못할 낙하면 막는다 */
const SPARE_HP = 4
/**
 * 물이 없거나 물을 못 쓰는 네더에서 용암이나 까마득한 바닥으로 떨어지면, 곁의 벽에 블록을 이어 붙여 발밑을 받친다.
 * 벼랑 가에서 맞아 밀려나면 걸음을 조심해도 소용이 없다.
 */
export function attachBlockLanding(bot: Bot, note: (fell: number) => void): () => void {
  let peak = -Infinity, swapped = 0, placedAt = 0
  const tick = () => {
    const e = bot.entity
    if (!e) return
    if (e.onGround || isLiquid(at(bot, feet(bot)))) { peak = e.position.y; return }
    peak = Math.max(peak, e.position.y)
    if (e.velocity.y > -0.35 || Date.now() - placedAt < 150) return
    const nether = dimensionOf(bot) === 'the_nether'
    if (!nether && bot.inventory.items().some((i) => i.name === 'water_bucket')) return
    const land = predictLanding((p) => isSolid(at(bot, p)) || isLava(at(bot, p)) || at(bot, p)?.name === 'water', e.position, e.velocity, 120, airPush(bot))
    const floor = land && at(bot, land.spot)
    if (floor?.name === 'water' || (floor && !isLava(floor) && peak - land!.spot.y - 1 - 3 < bot.health - SPARE_HP)) return
    catching.set(bot, Date.now())
    const slot = bot.inventory.slots.slice(HOTBAR, HOTBAR + 9).findIndex((i) => isFiller(i?.name))
    if (slot < 0) {
      const inside = bot.inventory.items().find((i) => isFiller(i.name))
      if (inside && Date.now() - swapped > 300) { swapped = Date.now(); swapToHand(bot, inside.slot) }
      return
    }
    const next = e.position.plus(e.velocity)
    const cell = new Vec3(Math.floor(next.x), Math.floor(Math.min(next.y, e.position.y)) - 1, Math.floor(next.z))
    const steps = bridgeTo((p) => isSolid(at(bot, p)), (p) => !!at(bot, p) && !isSolid(at(bot, p)), cell)
    const eye = e.position.offset(0, EYE, 0)
    if (!steps || steps.some((s) => s.cell.offset(0.5, 0.5, 0.5).distanceTo(eye) > PLACE_REACH)) return
    const name = bot.inventory.slots[HOTBAR + slot]!.name
    placedAt = Date.now()
    bot.setQuickBarSlot(slot)
    // 이번 틱의 위치가 서버에 간 다음에 놓는다. 답을 기다리면 그사이 지나쳐 떨어지므로 놓인 것으로 치고 그 위에 선다
    setImmediate(() => {
      const raw = bot as unknown as RawPlace
      for (const { on, cell: c } of steps) {
        void raw._genericPlace({ position: on }, c.minus(on), { forceLook: 'ignore' }).catch(() => {})
        raw._updateBlockState(c, bot.registry.blocksByName[name].defaultState!)
      }
      note(peak - cell.y - 1)
    })
  }
  bot.on('physicsTick', tick)
  return () => { bot.removeListener('physicsTick', tick) }
}
