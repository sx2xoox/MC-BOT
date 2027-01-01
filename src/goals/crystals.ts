import type { Bot } from 'mineflayer'
import type { Entity } from 'prismarine-entity'
import { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { setLuring, threats } from '../skills/combat.ts'
import { escapeSmoke, smokeNear } from '../skills/smoke.ts'
import { eat, pickFood } from '../skills/eat.ts'
import { dig } from '../skills/blocks.ts'
import { bestBow, count, equip, equipWeapon, fillerCount, hasShield } from '../skills/inventory.ts'
import { goals, goTo } from '../skills/move.ts'
import { pillar } from './pearls.ts'
import { runStraight } from '../skills/run.ts'
import { DIRS, at, feet, isPassable, isSolid } from '../skills/world.ts'

/**
 * 엔드 수정을 활로 터뜨린다. 수정은 드래곤을 1초에 2씩 낫게 하고, 많이 남아 있을수록 드래곤이 내려앉지 않는다.
 * 쇠창살에 싸인 두 개는 탑 옆에 기둥을 쌓고 올라가 창살을 뜯은 다음, 내려와서 그 구멍으로 쏜다.
 */
const EYE = 1.62
const SPEED = 3, DRAG = 0.99, GRAVITY = 0.05
/** 수정의 몸통은 가로 2, 높이 2 */
const HALF = 1, TALL = 2
const MAX_MISSES = 5
/** 드래곤이 내려앉고 날아오르는 가운데서는 쏘지 않는다 */
const CENTER = 20
/** 드래곤에게 한 번 받히고 연기를 한 번 맞아도 사는 체력 */
const SAFE_HP = 17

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
const DIVE = 24
/** 내려앉아 있는 상태 번호. 그때는 몸이 움직이지 않는다 */
const PERCHED = new Set([5, 6, 7])
const dragonOf = (bot: Bot) => Object.values(bot.entities).find((e) => e.name === 'ender_dragon' && e.isValid)
const diving = (bot: Bot) => { const d = dragonOf(bot); return !!d && !PERCHED.has(Number((d.metadata as unknown[])?.[16])) && hasShield(bot) && d.position.y - bot.entity.position.y < 12 && d.position.distanceTo(bot.entity.position) < DIVE }
/**
 * 수정이 깨지면 드래곤은 불을 쏘러 곧장 날아와 그대로 몸을 스친다. 날개에 치이면 방패를 들어도 수십 칸을 날아가 떨어져 죽는다.
 * 낮게 이쪽으로 머리를 두고 오는 중인가
 */
const CHARGE = 45
const charging = (bot: Bot) => {
  const d = dragonOf(bot)
  if (!d || PERCHED.has(Number((d.metadata as unknown[])?.[16]))) return false
  const p = bot.entity.position, dx = p.x - d.position.x, dz = p.z - d.position.z, far = Math.hypot(dx, dz)
  return far > 6 && far < CHARGE && d.position.y - p.y < 16 && (Math.sin(d.yaw) * dx + Math.cos(d.yaw) * dz) / far > 0.8
}
/** 드래곤은 빨리 꺾지 못하므로, 오는 길과 직각으로 내달려 비켜선다. 이미 코앞이면 방패를 든다. */
async function evade(ctx: Ctx) {
  const { bot } = ctx
  for (let t = 0; t < 8 && charging(bot); t++) {
    ctx.progress()
    const d = dragonOf(bot)!, p = bot.entity.position
    const way = Math.atan2(p.z - d.position.z, p.x - d.position.x)
    const open = [1.4, -1.4].map((a) => p.offset(Math.cos(way + a) * 14, 0, Math.sin(way + a) * 14))
      .filter((to) => !smokeNear(bot, to) && Math.hypot(to.x, to.z) > 14 && groundY(bot, Math.floor(to.x), Math.floor(to.z)) !== undefined)
      .sort((a, b) => Math.hypot(b.x, b.z) - Math.hypot(a.x, a.z))
    let moved = 0
    for (const to of open) if ((moved = await runStraight(ctx, to, 1500, 2, () => !charging(bot))) > 2) break
    if (moved <= 2) break
  }
  if (diving(bot)) await shieldUp(ctx)
}
/** 섬 한가운데는 드래곤이 내려앉고 맴도는 곳이라, 가로지르게 되면 거쳐 갈 둘레의 한 점 */
export function around(from: { x: number; z: number }, to: { x: number; z: number }): { x: number; z: number } | undefined {
  const dx = to.x - from.x, dz = to.z - from.z, len = Math.hypot(dx, dz)
  if (len < 1) return undefined
  const t = -(from.x * dx + from.z * dz) / (len * len)
  if (t <= 0 || t >= 1) return undefined
  const x = from.x + dx * t, z = from.z + dz * t, off = Math.hypot(x, z)
  if (off >= CENTER - 3) return undefined
  const side = off > 0.5 ? { x: x / off, z: z / off } : { x: -dz / len, z: dx / len }
  return { x: side.x * (CENTER + 8), z: side.z * (CENTER + 8) }
}
/** 가운데를 피해 달려간다. 드래곤이 덮쳐 오면 멈춘다. */
async function dash(ctx: Ctx, to: Vec3, within: number): Promise<number> {
  const { bot } = ctx
  const from = bot.entity.position.clone()
  // 연기에 들어서면 1초에 6씩 깎인다
  const stop = () => menaced(bot) || smokeNear(bot, bot.entity.position)
  for (let t = 0; t < 80 && smokeNear(bot, to) && !stop(); t++) { ctx.progress(); await ctx.sleep(100) }
  const mid = around(from, to)
  if (mid) await runStraight(ctx, new Vec3(mid.x, from.y, mid.z), 12_000, 3, stop)
  if (!stop()) await runStraight(ctx, to, 15_000, within, stop)
  return bot.entity.position.distanceTo(from)
}

/** 앉은 드래곤의 머리 가까이인가. 거기서 먹거나 숨으면 머리에 받혀 죽는다. 드래곤 단계가 알아서 물러나 쉰다 */
export const underHead = (bot: Bot) => {
  const d = dragonOf(bot)
  return !!d && [5, 6, 7].includes(Number((d.metadata as unknown[])?.[16] ?? 0)) && Math.hypot(d.position.x - bot.entity.position.x, d.position.z - bot.entity.position.z) < 12
}
export const menaced = (bot: Bot) => charging(bot) || diving(bot)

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
    if (!smokeNear(bot, here) && Math.hypot(here.x, here.z) >= CENTER && solve(bot, here.offset(0, EYE, 0), c) !== undefined) found.push({ crystal, spot: here.clone(), cost: here.distanceTo(c) * 0.7 })
    for (let a = 0; a < 16; a++) for (const r of [20, 28, 36, 44, 52, 60, 66, 72]) {
      const x = Math.floor(c.x + Math.cos(a * Math.PI / 8) * r), z = Math.floor(c.z + Math.sin(a * Math.PI / 8) * r)
      if (Math.hypot(x, z) > 60 || Math.hypot(x, z) < CENTER) continue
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

/** 창살은 수정을 가운데 둔 5x5의 테두리다 */
const CAGE = 2
/** 창살을 뜯을 면. 섬 안쪽에서 그 면을 똑바로 마주 보고 쏘게 된다. 창살이 없거나 이미 뜯었으면 undefined */
function cageSide(bot: Bot, c: Vec3): Vec3 | undefined {
  const inward = (d: Vec3) => -(d.x * c.x + d.z * c.z)
  const side = [...DIRS].sort((a, b) => inward(b) - inward(a))[0]
  return holes(c, side).some((p) => at(bot, p)?.name === 'iron_bars') ? side : undefined
}
/** 비스듬히 올라온 화살이 지나는 칸들 */
const holes = (c: Vec3, side: Vec3) => [0, 1].map((up) => c.floored().plus(side.scaled(CAGE)).offset(0, up, 0))

/** 수정을 직접 치면 폭발에 죽는다. 창살만 뜯고 내려온다. */
async function openCage(ctx: Ctx, c: Vec3) {
  // 오르는 동안만 엔더맨을 못 본 체한다. 내려와서까지 그러면 등 뒤에서 맞고만 있게 된다
  try { await climbCage(ctx, c) } finally { setLuring(0) }
}
async function climbCage(ctx: Ctx, c: Vec3) {
  const { bot, log } = ctx
  const side = cageSide(bot, c)!
  const base = c.floored().plus(side.scaled(CAGE + 1))
  // 오르다 끊겼으면 그 자리에 기둥이 서 있으므로 바닥은 옆 칸으로 잰다
  const climbing = feet(bot).x === base.x && feet(bot).z === base.z
  const y = groundY(bot, base.x, base.z) ?? groundY(bot, base.x + side.x, base.z + side.z)
  if (y === undefined) throw new SkillFailed('탑 옆에 설 데가 없음')
  const top = Math.floor(c.y) - 3
  if (fillerCount(bot) < top - (climbing ? feet(bot).y : y) + 2) throw new SkillFailed('기둥을 쌓을 블록이 모자람')
  setLuring(60_000)
  if (!climbing) {
    if (bot.food < 18 && pickFood(bot)) await attempt(eat(ctx, 20)) // 오르다 배고파 멈추지 않게
    await dash(ctx, base.offset(0.5, 0, 0.5), 2)
    if (menaced(bot)) return evade(ctx)
    if (bot.health < SAFE_HP || smokeNear(bot, bot.entity.position)) return // 몸부터 추스르고 오른다
    await goTo(ctx, new goals.GoalBlock(base.x, y, base.z), 20_000)
  }
  log.event('crystal', { pos: c, cage: true }, `창살을 뜯으러 올라감 @ ${base} (${top - y}칸)`)
  await pillar(ctx, top)
  // 연기는 높이가 반 칸이라, 불덩이가 떨어지면 한두 칸만 내려가도 벗어난다
  for (const p of holes(c, side)) { if (smokeNear(bot, bot.entity.position)) break; await dig(ctx, p) }
  // 발밑을 캐며 한 칸씩 내려온다
  while (feet(bot).y > y) {
    const under = feet(bot).offset(0, -1, 0)
    await dig(ctx, under)
    for (let t = 0; t < 20 && feet(bot).y > under.y; t++) await ctx.sleep(30)
    ctx.progress()
  }
}

export async function shootCrystal(ctx: Ctx) {
  const { bot, memory, log } = ctx
  const alive = Object.values(bot.entities).filter((e) => e.name === 'end_crystal' && e.isValid && !memory.banned(key(e)))
  if (smokeNear(bot, bot.entity.position)) {
    await escapeSmoke(ctx) // 연기가 옅어지기를 기다리면 죽는다
    if (smokeNear(bot, bot.entity.position)) return
  }
  if (bot.health < SAFE_HP && pickFood(bot) && !smokeNear(bot, bot.entity.position)) {
    if (bot.food < 20) await attempt(eat(ctx, 20))
    for (let t = 0; t < 200 && bot.health < SAFE_HP && !menaced(bot) && !threats(bot).length && !smokeNear(bot, bot.entity.position); t++) { ctx.progress(); await ctx.sleep(100) }
  }
  if (menaced(bot)) return evade(ctx)
  const shot = pick(ctx, alive)
  if (!shot) {
    const caged = alive.filter((e) => cageSide(bot, e.position) && !memory.banned(`cage${key(e)}`))
      .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0]
    if (caged) {
      if (!(await attempt(openCage(ctx, caged.position)))) memory.ban(`cage${key(caged)}`, 90_000)
      return
    }
    memory.ban('crystals', 15 * 60_000); log.event('crystal', { left: alive.length }, `쏠 수 있는 수정이 없음(${alive.length}개 남음)`)
    return
  }
  const { crystal, spot } = shot
  const c = crystal.position.clone()
  const off = () => Math.hypot(bot.entity.position.x - spot.x, bot.entity.position.z - spot.z)
  if (off() > 1.5) {
    const moved = await dash(ctx, spot, 1)
    if (menaced(bot)) return evade(ctx)
    if (moved < 1 || off() > 3) await attempt(goTo(ctx, new goals.GoalNearXZ(spot.x, spot.z, 1), 15_000))
  }
  for (let miss = 0; miss < MAX_MISSES; miss++) {
    const bow = bestBow(bot)
    if (!bow || !count(bot, 'arrow') || smokeNear(bot, bot.entity.position)) return
    if (solve(bot, bot.entity.position.offset(0, EYE, 0), c) === undefined) { if (off() > 2) memory.ban(key(crystal), 30_000); break }
    await equip(ctx, bow)
    bot.activateItem()
    try {
      for (const end = Date.now() + 1100; Date.now() < end;) { ctx.check(); ctx.progress(); await ctx.sleep(50); if (smokeNear(bot, bot.entity.position)) return; if (menaced(bot)) { await evade(ctx); return } }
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
