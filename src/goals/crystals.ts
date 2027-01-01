import type { Bot } from 'mineflayer'
import type { Entity } from 'prismarine-entity'
import { Vec3 } from 'vec3'
import { attempt, type Ctx } from '../core/context.ts'
import { setLuring } from '../skills/combat.ts'
import { escapeSmoke, smokeNear } from '../skills/smoke.ts'
import { eat, pickFood } from '../skills/eat.ts'
import { count, equip, equipWeapon, find, hasShield } from '../skills/inventory.ts'
import { goals, goTo } from '../skills/move.ts'
import { runStraight } from '../skills/run.ts'
import { at, isPassable, isSolid } from '../skills/world.ts'

/**
 * 엔드 수정을 활로 터뜨린다. 수정은 드래곤을 1초에 2씩 낫게 하고, 많이 남아 있을수록 드래곤이 내려앉지 않는다.
 * 쇠창살에 싸인 두 개는 화살이 닿지 않아 남겨 둔다.
 */
const EYE = 1.62
const SPEED = 3, DRAG = 0.99, GRAVITY = 0.05
/** 수정의 몸통은 가로 2, 높이 2 */
const HALF = 1, TALL = 2
const MAX_MISSES = 5
/** 드래곤에게 한 번 받히고 연기를 한 번 맞아도 사는 체력 */
const SAFE_HP = 14

/** 화살이 (수평 거리, 높이 차)의 과녁을 맞히는 가장 낮은 각도. 닿지 않으면 undefined */
export function aimPitch(across: number, up: number): number | undefined {
  const heightAt = (pitch: number) => {
    let x = 0, y = 0, vx = Math.cos(pitch) * SPEED, vy = Math.sin(pitch) * SPEED
    for (let t = 0; t < 120; t++) {
      if (x + vx >= across) return y + vy * ((across - x) / vx)
      x += vx; y += vy; vx *= DRAG; vy = vy * DRAG - GRAVITY
    }
    return -Infinity
  }
  for (let pitch = -0.5; pitch < 1.3; pitch += 0.02) {
    if (heightAt(pitch) < up) continue
    let low = pitch - 0.02, high = pitch
    for (let i = 0; i < 12; i++) { const mid = (low + high) / 2; if (heightAt(mid) < up) low = mid; else high = mid }
    return high
  }
  return undefined
}

/** from에서 target을 겨눈 화살이 블록에 막히지 않고 수정에 닿는가 */
function clearShot(bot: Bot, from: Vec3, crystal: Vec3, target: Vec3, pitch: number): boolean {
  const across = Math.hypot(target.x - from.x, target.z - from.z)
  const dir = new Vec3((target.x - from.x) / across, 0, (target.z - from.z) / across)
  const p = from.clone(), v = dir.scaled(Math.cos(pitch) * SPEED).offset(0, Math.sin(pitch) * SPEED, 0)
  for (let t = 0; t < 120; t++) {
    for (let k = 0; k < 6; k++) {
      p.add(v.scaled(1 / 6))
      if (Math.abs(p.x - crystal.x) < HALF && Math.abs(p.z - crystal.z) < HALF && p.y > crystal.y && p.y < crystal.y + TALL) return true
      const b = at(bot, p.floored())
      if (!b || !isPassable(b)) return false
    }
    v.x *= DRAG; v.z *= DRAG; v.y = v.y * DRAG - GRAVITY
  }
  return false
}

/** 낮게 날아드는 드래곤에게 받히면 한 번에 9씩, 날개까지 세 번이면 죽는다 */
const DIVE = 15
const dragonOf = (bot: Bot) => Object.values(bot.entities).find((e) => e.name === 'ender_dragon' && e.isValid)
export const diving = (bot: Bot) => { const d = dragonOf(bot); return !!d && hasShield(bot) && d.position.distanceTo(bot.entity.position) < DIVE }
/** 드래곤이 지나갈 때까지 그쪽으로 방패를 든다. 활시위는 손에 든 칸을 바꿔야 쏘지 않고 풀린다. */
async function shieldUp(ctx: Ctx) {
  const { bot } = ctx
  bot.setQuickBarSlot((bot.quickBarSlot + 1) % 9)
  await equipWeapon(ctx)
  bot.activateItem(true)
  try {
    for (let t = 0; t < 60 && diving(bot) && !smokeNear(bot, bot.entity.position); t++) { ctx.progress(); await bot.lookAt(dragonOf(bot)!.position.offset(0, 1, 0), true); await ctx.sleep(50) }
  } finally { bot.deactivateItem() }
}

const aimAt = (c: Vec3) => c.offset(0, 1.3, 0)
function solve(bot: Bot, eye: Vec3, crystal: Vec3): number | undefined {
  const target = aimAt(crystal)
  const pitch = aimPitch(Math.hypot(target.x - eye.x, target.z - eye.z), target.y - eye.y)
  return pitch !== undefined && clearShot(bot, eye, crystal, target, pitch) ? pitch : undefined
}

/** (x, z)에서 설 수 있는 땅의 발 높이 */
function groundY(bot: Bot, x: number, z: number): number | undefined {
  for (let y = 72; y > 50; y--) if (isSolid(at(bot, new Vec3(x, y - 1, z)))) return isPassable(at(bot, new Vec3(x, y, z))) && isPassable(at(bot, new Vec3(x, y + 1, z))) ? y : undefined
  return undefined
}

interface Shot { crystal: Entity; spot: Vec3 }
/** 가까이 걸어가 쏠 수 있는 수정과 자리. 멀수록 화살이 퍼지므로 거리도 함께 따진다. */
function pick(ctx: Ctx, crystals: Entity[]): Shot | undefined {
  const { bot } = ctx
  const here = bot.entity.position
  const found: (Shot & { cost: number })[] = []
  for (const crystal of crystals) {
    const c = crystal.position
    if (!smokeNear(bot, here) && solve(bot, here.offset(0, EYE, 0), c) !== undefined) found.push({ crystal, spot: here.clone(), cost: here.distanceTo(c) * 0.7 })
    for (let a = 0; a < 16; a++) for (const r of [20, 28, 36, 44, 52, 60]) {
      const x = Math.floor(c.x + Math.cos(a * Math.PI / 8) * r), z = Math.floor(c.z + Math.sin(a * Math.PI / 8) * r)
      if (Math.hypot(x, z) > 60 || Math.hypot(x, z) < 12) continue
      const cost = Math.hypot(x - here.x, z - here.z) + r * 0.7 + 8
      if (found.some((f) => f.cost < cost)) continue
      const y = groundY(bot, x, z)
      if (y === undefined) continue
      const spot = new Vec3(x + 0.5, y, z + 0.5)
      if (!smokeNear(bot, spot) && solve(bot, spot.offset(0, EYE, 0), c) !== undefined) found.push({ crystal, spot, cost })
    }
  }
  return found.sort((a, b) => a.cost - b.cost)[0]
}

const key = (c: Entity) => `crystal${c.position.floored()}`
/** 지금 활로 노릴 수정이 남았는가 */
export const shootable = ({ bot, memory }: Ctx) => count(bot, 'bow') > 0 && count(bot, 'arrow') > 0 && !memory.banned('crystals')
  && Object.values(bot.entities).some((e) => e.name === 'end_crystal' && e.isValid && !memory.banned(key(e)))

export async function shootCrystal(ctx: Ctx) {
  const { bot, memory, log } = ctx
  const alive = Object.values(bot.entities).filter((e) => e.name === 'end_crystal' && e.isValid && !memory.banned(key(e)))
  if (smokeNear(bot, bot.entity.position)) {
    await escapeSmoke(ctx) // 연기가 옅어지기를 기다리면 죽는다
    if (smokeNear(bot, bot.entity.position)) return
  }
  if (bot.health < SAFE_HP && pickFood(bot) && !smokeNear(bot, bot.entity.position)) {
    if (bot.food < 20) await attempt(eat(ctx, 20))
    for (let t = 0; t < 60 && bot.health < SAFE_HP && !smokeNear(bot, bot.entity.position); t++) { ctx.progress(); await ctx.sleep(100) }
  }
  const shot = pick(ctx, alive)
  if (!shot) { memory.ban('crystals', 120_000); log.event('crystal', { left: alive.length }, `쏠 수 있는 수정이 없음(${alive.length}개 남음)`); return }
  const { crystal, spot } = shot
  const c = crystal.position.clone()
  const off = () => Math.hypot(bot.entity.position.x - spot.x, bot.entity.position.z - spot.z)
  setLuring(20_000) // 화난 엔더맨을 상대하느라 연기 속에 머물지 않게
  if (off() > 1.5) {
    if (await runStraight(ctx, spot, 12_000, 1) < 1 || off() > 3) await attempt(goTo(ctx, new goals.GoalNearXZ(spot.x, spot.z, 1), 15_000))
  }
  for (let miss = 0; miss < MAX_MISSES; miss++) {
    const bow = find(bot, 'bow')
    if (!bow || !count(bot, 'arrow') || smokeNear(bot, bot.entity.position)) return
    if (solve(bot, bot.entity.position.offset(0, EYE, 0), c) === undefined) { if (off() > 2) memory.ban(key(crystal), 30_000); break }
    await equip(ctx, bow)
    bot.activateItem()
    try {
      for (const end = Date.now() + 1100; Date.now() < end;) { ctx.check(); ctx.progress(); await ctx.sleep(50); if (smokeNear(bot, bot.entity.position)) return; if (diving(bot)) { await shieldUp(ctx); return } }
      const eye = bot.entity.position.offset(0, EYE - 0.1, 0), target = aimAt(c)
      const pitch = aimPitch(Math.hypot(target.x - eye.x, target.z - eye.z), target.y - eye.y)
      if (pitch === undefined) break
      await bot.look(Math.atan2(-(target.x - eye.x), -(target.z - eye.z)), pitch, true)
      await ctx.sleep(100) // 시선이 서버에 닿은 뒤에 놓는다
    } finally { if (bot.heldItem?.name === 'bow') bot.deactivateItem() }
    for (let t = 0; t < 40 && crystal.isValid; t++) await ctx.sleep(50)
    log.event('crystal', { pos: c, hit: !crystal.isValid, arrows: count(bot, 'arrow') }, `수정 ${c.floored()} ${crystal.isValid ? '빗나감' : '파괴'} (${Math.round(spot.distanceTo(c))}칸, 화살 ${count(bot, 'arrow')}개 남음)`)
    if (!crystal.isValid) return
  }
  if (crystal.isValid) memory.ban(key(crystal), 60_000)
}
