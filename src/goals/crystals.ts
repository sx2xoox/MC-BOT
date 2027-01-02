import type { Bot } from 'mineflayer'
import { meta } from '../core/compat.ts'
import type { Entity } from 'prismarine-entity'
import { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { setLuring, threats } from '../skills/combat.ts'
import { leap } from '../skills/leap.ts'
import { burst, escapeSmoke, smokeNear, inSmoke } from '../skills/smoke.ts'
import { eat, pickFood } from '../skills/eat.ts'
import { fletch } from './bow.ts'
import { dig, placeFiller } from '../skills/blocks.ts'
import { bestBow, count, equip, equipWeapon, fillerCount, hasShield } from '../skills/inventory.ts'
import { goals, goTo } from '../skills/move.ts'
import { pillar } from './pearls.ts'
import { runStraight } from '../skills/run.ts'
import { DIRS, at, feet, isPassable, isSolid } from '../skills/world.ts'

/**
 * 엔드 수정을 활로 터뜨린다. 수정은 드래곤을 1초에 2씩 낫게 하고, 많이 남아 있을수록 드래곤이 내려앉지 않는다.
 * 쇠창살에 싸인 두 개와 화살이 떨어진 뒤에 남은 것은 탑 옆에 기둥을 쌓고 올라가 칼로 친다.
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
const diving = (bot: Bot) => { const d = dragonOf(bot); return !!d && !PERCHED.has(Number(meta(d, 16))) && hasShield(bot) && d.position.y - bot.entity.position.y < 12 && d.position.distanceTo(bot.entity.position) < DIVE }
/**
 * 수정이 깨지면 드래곤은 불을 쏘러 곧장 날아와 그대로 몸을 스친다. 날개에 치이면 방패를 들어도 수십 칸을 날아가 떨어져 죽는다.
 * 낮게 이쪽으로 머리를 두고 오는 중인가
 */
const CHARGE = 45
const charging = (bot: Bot) => {
  const d = dragonOf(bot)
  if (!d || PERCHED.has(Number(meta(d, 16)))) return false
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
  const stop = () => menaced(bot) || inSmoke(bot)
  for (let t = 0; t < 80 && smokeNear(bot, to) && !stop(); t++) { ctx.progress(); await ctx.sleep(100) }
  const mid = around(from, to)
  if (mid) await runStraight(ctx, new Vec3(mid.x, from.y, mid.z), 12_000, 3, stop)
  if (!stop()) await runStraight(ctx, to, 15_000, within, stop)
  return bot.entity.position.distanceTo(from)
}

/** 앉은 드래곤의 머리 가까이인가. 거기서 먹거나 숨으면 머리에 받혀 죽는다. 드래곤 단계가 알아서 물러나 쉰다 */
export const underHead = (bot: Bot) => {
  const d = dragonOf(bot)
  return !!d && [5, 6, 7].includes(Number(meta(d, 16) ?? 0)) && Math.hypot(d.position.x - bot.entity.position.x, d.position.z - bot.entity.position.z) < 20
}
export const menaced = (bot: Bot) => charging(bot) || diving(bot)

/** 드래곤이 지나갈 때까지 그쪽으로 방패를 든다. 활시위는 손에 든 칸을 바꿔야 쏘지 않고 풀린다. */
async function shieldUp(ctx: Ctx) {
  const { bot } = ctx
  bot.setQuickBarSlot((bot.quickBarSlot + 1) % 9)
  await equipWeapon(ctx)
  bot.activateItem(true)
  try {
    for (let t = 0; t < 60 && diving(bot) && !inSmoke(bot); t++) { ctx.progress(); await bot.lookAt(dragonOf(bot)!.position.offset(0, 1, 0), true); await ctx.sleep(50) }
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
const canShoot = (bot: Bot) => count(bot, 'bow') > 0 && count(bot, 'arrow') > 0
/** 탑 옆 기둥에 설 발 높이. 여기서는 수정을 받친 기반암과 탑이 폭발을 가려 준다 */
const perchY = (c: Vec3) => Math.floor(c.y) - 3
/** 내려와서 바로 침대 자리의 벽을 세울 몫까지 들고 오른다. 한 개가 모자라 드래곤이 앉아 있는 50초를 구경만 한 적이 있다 */
const WALL_FILLER = 10
const fillerFor = (e: Entity) => perchY(e.position) - 58 + WALL_FILLER
/** 섬 땅바닥 높이는 60 안팎이다 */
const climbable = (ctx: Ctx, e: Entity) => !ctx.memory.banned(`cage${key(e)}`) && fillerCount(ctx.bot) >= fillerFor(e)
/**
 * 블록이 모자라 오르지 못하는 수정까지 다 없애려면 몇 개가 더 있어야 하는가. 하나라도 남으면 드래곤이 침대로 깎은 체력을 도로 채운다.
 * 가장 높은 탑 둘에는 마흔 개쯤씩 든다.
 */
export function fillerShort(ctx: Ctx): number {
  const have = fillerCount(ctx.bot)
  const needs = Object.values(ctx.bot.entities).filter((e) => e.name === 'end_crystal' && e.isValid && !ctx.memory.banned(`cage${key(e)}`)).map(fillerFor)
  return needs.some((n) => n > have) ? Math.min(...needs.filter((n) => n > have)) + 4 : 0
}
/** 지금 없앨 수 있는 수정이 남았는가 */
export const shootable = (ctx: Ctx) => !ctx.memory.banned('crystals') && Object.values(ctx.bot.entities).some((e) => e.name === 'end_crystal' && e.isValid &&
  ((canShoot(ctx.bot) && !ctx.memory.banned(key(e))) || climbable(ctx, e)))

/** 창살은 수정을 가운데 둔 5x5의 테두리다 */
const CAGE = 2
/** 비스듬히 올라온 화살이 지나는 칸들 */
const holes = (c: Vec3, side: Vec3) => [0, 1].map((up) => c.floored().plus(side.scaled(CAGE)).offset(0, up, 0))

/** 탑 바깥에 바짝 붙은 기둥 자리. 탑은 가운데에서 5칸까지 굵다 */
function perch(bot: Bot, c: Vec3): { base: Vec3; side: Vec3 } | undefined {
  const inward = (d: Vec3) => -(d.x * c.x + d.z * c.z)
  // 쌓다 만 기둥이 남았으면 그 바로 옆 줄로 오른다
  for (const off of [0, 1, -1]) for (const d of [...DIRS].sort((a, b) => inward(b) - inward(a))) for (let k = CAGE + 1; k <= 6; k++) {
    const p = c.floored().plus(d.scaled(k)).offset(d.z * off, 0, d.x * off)
    if (isPassable(at(bot, new Vec3(p.x, perchY(c), p.z))) && isPassable(at(bot, new Vec3(p.x, perchY(c) + 1, p.z)))) {
      const ground = groundY(bot, p.x, p.z) ?? groundY(bot, p.x + d.x, p.z + d.z)
      // 전에 쌓다 만 기둥이 남은 자리에서 다시 오르면 한 칸마다 그것을 캐느라 곡괭이를 다 쓰고 몇 분을 매달린다
      const mine = feet(bot).x === p.x && feet(bot).z === p.z
      const clear = ground !== undefined && !Array.from({ length: Math.max(0, perchY(c) - Math.max(ground + 1, mine ? feet(bot).y : 0)) }, (_, n) => perchY(c) - 1 - n).some((y) => isSolid(at(bot, new Vec3(p.x, y, p.z))))
      if (clear) return { base: p, side: d }
      break
    }
  }
  return undefined
}

/** 수정과 같은 높이에서 치면 폭발에 죽지만, 탑에 가린 아래에서는 다치지 않는다. 서버는 거리만 보고 시야는 따지지 않는다. */
async function smash(ctx: Ctx, crystal: Entity) {
  // 오르는 동안만 엔더맨을 못 본 체한다. 내려와서까지 그러면 등 뒤에서 맞고만 있게 된다
  try { await climb(ctx, crystal) } finally { setLuring(0) }
}
async function climb(ctx: Ctx, crystal: Entity) {
  const { bot, log } = ctx
  const c = crystal.position.clone(), found = perch(bot, c)
  if (!found) throw new SkillFailed('탑 옆에 설 데가 없음')
  const { base, side } = found
  // 오르다 끊겼으면 그 자리에 기둥이 서 있으므로 바닥은 옆 칸으로 잰다
  const climbing = feet(bot).x === base.x && feet(bot).z === base.z
  const y = groundY(bot, base.x, base.z) ?? groundY(bot, base.x + side.x, base.z + side.z)
  if (y === undefined) throw new SkillFailed('탑 옆에 설 데가 없음')
  // 가장 굵은 탑은 여섯 칸 떨어져 서게 되어 팔이 닿지 않는다. 두 칸 더 올라 가림벽을 세우고 그 뒤에 붙어 친다
  const wide = Math.max(Math.abs(base.x - c.floored().x), Math.abs(base.z - c.floored().z)) > 5
  const top = perchY(c) + (wide ? 2 : 0)
  if (fillerCount(bot) < top - (climbing ? feet(bot).y : y) + 2) throw new SkillFailed('기둥을 쌓을 블록이 모자람')
  if (!climbing) {
    if (bot.food < 18 && pickFood(bot)) await attempt(eat(ctx, 20)) // 오르다 배고파 멈추지 않게
    await dash(ctx, base.offset(0.5, 0, 0.5), 2)
    if (menaced(bot)) return evade(ctx)
    if (bot.health < SAFE_HP || inSmoke(bot)) return // 몸부터 추스르고 오른다
    await goTo(ctx, new goals.GoalBlock(base.x, y, base.z), 20_000)
  }
  log.event('crystal', { pos: c, climb: true }, `수정을 치러 올라감 @ ${base} (${top - y}칸)`)
  setLuring(60_000)
  await pillar(ctx, top)
  if (feet(bot).y < top) throw new SkillFailed('기둥을 다 쌓지 못함')
  if (wide) {
    for (const up of [0, 1]) await placeFiller(ctx, new Vec3(base.x, top + up, base.z).minus(side))
    await bot.look(Math.atan2(side.x, side.z), 0, true)
    bot.setControlState('sneak', true)
    bot.setControlState('forward', true)
    try { await ctx.sleep(500) } finally { bot.clearControlStates() }
  }
  await equipWeapon(ctx)
  for (let n = 0; n < 4 && crystal.isValid; n++) {
    await bot.lookAt(c.offset(0, 0.5, 0), true)
    bot.attack(crystal)
    for (let t = 0; t < 14 && crystal.isValid; t++) await ctx.sleep(50)
  }
  log.event('crystal', { pos: c, hit: !crystal.isValid, climb: true }, `수정 ${c.floored()} ${crystal.isValid ? '을 기둥에서 치지 못함' : '을 기둥에서 깨뜨림'} (체력 ${Math.round(bot.health)})`)
  // 창살에 싸였고 닿지도 않으면 뜯어 두고 내려와 쏜다. 연기는 높이가 반 칸이라 한두 칸만 내려가도 벗어난다
  if (crystal.isValid && !inSmoke(bot)) for (const p of holes(c, side)) if (at(bot, p)?.name === 'iron_bars') await attempt(dig(ctx, p))
  // 물이 있으면 뛰어내리고, 없으면 발밑을 캐며 한 칸씩 내려온다. 맞아서 기둥에서 떨어졌으면 땅을 파고 있지 않는다
  if (feet(bot).y - y >= 4 && await leap(ctx, side)) return
  while (feet(bot).y > y && feet(bot).x === base.x && feet(bot).z === base.z) {
    const under = feet(bot).offset(0, -1, 0)
    await dig(ctx, under)
    for (let t = 0; t < 20 && feet(bot).y > under.y; t++) await ctx.sleep(30)
    ctx.progress()
  }
}

/** 지금 선 자리에서 바로 쏠 수 있는 수정 */
export function shotHere(ctx: Ctx): Entity | undefined {
  const { bot } = ctx
  if (!canShoot(bot) || Math.hypot(bot.entity.position.x, bot.entity.position.z) < CENTER - 4) return
  const eye = bot.entity.position.offset(0, EYE, 0)
  return Object.values(bot.entities).filter((e) => e.name === 'end_crystal' && e.isValid && !ctx.memory.banned(key(e)) && solve(bot, eye, e.position) !== undefined)
    .sort((a, b) => a.position.distanceTo(eye) - b.position.distanceTo(eye))[0]
}

/** 연기 위에 올라서 있으면 걷힐 때까지 그대로 선다. 내려서서 가로질러 가면 다시 맞는다. 서 있을 까닭이 없었으면 false */
export async function sitOut(ctx: Ctx): Promise<boolean> {
  const { bot } = ctx
  const above = () => smokeNear(bot, bot.entity.position) && !inSmoke(bot)
  if (!above()) return false
  if (bot.food < 20 && bot.health < 20 && pickFood(bot)) await attempt(eat(ctx, 20))
  for (let t = 0; t < 100 && above(); t++) {
    ctx.progress()
    // 높이 올라선 김에 보이는 수정을 쏜다. 걷히기만 기다리면 다음 불덩이가 와서 몇 분이고 기둥만 높아진다
    if (!menaced(bot)) {
      const seen = shotHere(ctx)
      if (seen) { await volley(ctx, seen, bot.entity.position.clone()); continue }
    }
    if (diving(bot)) await shieldUp(ctx)
    else if (t % 10 === 9 && !menaced(bot) && await burst(ctx)) return true
    await ctx.sleep(100)
  }
  return true
}

export async function shootCrystal(ctx: Ctx) {
  const { bot, memory, log } = ctx
  const alive = Object.values(bot.entities).filter((e) => e.name === 'end_crystal' && e.isValid && (!memory.banned(key(e)) || climbable(ctx, e)))
  if (inSmoke(bot)) {
    await escapeSmoke(ctx) // 연기가 옅어지기를 기다리면 죽는다
    if (inSmoke(bot)) return
  }
  if (await sitOut(ctx)) return
  if (bot.health < SAFE_HP && pickFood(bot) && !inSmoke(bot)) {
    if (bot.food < 20) await attempt(eat(ctx, 20))
    for (let t = 0; t < 200 && bot.health < SAFE_HP && !menaced(bot) && !threats(bot).length && !inSmoke(bot); t++) { ctx.progress(); await ctx.sleep(100) }
  }
  if (menaced(bot)) return evade(ctx)
  const shot = canShoot(bot) ? pick(ctx, alive.filter((e) => !memory.banned(key(e)))) : undefined
  if (!shot) {
    if (!threats(bot).length && await fletch(ctx)) return
    const next = alive.filter((e) => climbable(ctx, e)).sort((a, b) => a.position.y - b.position.y)[0]
    if (next) {
      if (!(await attempt(smash(ctx, next)))) memory.ban(`cage${key(next)}`, 60_000)
      return
    }
    memory.ban('crystals', 60_000); log.event('crystal', { left: alive.length }, `쏠 수 있는 수정이 없음(${alive.length}개 남음)`)
    return
  }
  const { crystal, spot } = shot
  const off = () => Math.hypot(bot.entity.position.x - spot.x, bot.entity.position.z - spot.z)
  if (off() > 1.5) {
    const moved = await dash(ctx, spot, 1)
    if (menaced(bot)) return evade(ctx)
    if (moved < 1 || off() > 3) await attempt(goTo(ctx, new goals.GoalNearXZ(spot.x, spot.z, 1), 15_000))
  }
  await volley(ctx, crystal, spot)
}

/** 선 자리에서 수정이 깨질 때까지 쏜다 */
async function volley(ctx: Ctx, crystal: Entity, spot: Vec3) {
  const { bot, memory, log } = ctx
  const c = crystal.position.clone()
  const off = () => Math.hypot(bot.entity.position.x - spot.x, bot.entity.position.z - spot.z)
  for (let miss = 0; miss < MAX_MISSES; miss++) {
    const bow = bestBow(bot)
    if (!bow || !count(bot, 'arrow') || inSmoke(bot)) return
    if (solve(bot, bot.entity.position.offset(0, EYE, 0), c) === undefined) { if (off() > 2) memory.ban(key(crystal), 30_000); break }
    await equip(ctx, bow)
    bot.activateItem()
    try {
      for (const end = Date.now() + 1100; Date.now() < end;) { ctx.check(); ctx.progress(); await ctx.sleep(50); if (inSmoke(bot)) return; if (menaced(bot)) { await evade(ctx); return } }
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

/** 살아 있는 수정. 하나라도 있으면 드래곤은 침대 세 개로 깎은 것을 2분이면 도로 채운다 */
export const crystalsLeft = (bot: Bot) => Object.values(bot.entities).filter((e) => e.name === 'end_crystal' && e.isValid).length
