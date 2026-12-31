import type { Bot } from 'mineflayer'
import type { Entity } from 'prismarine-entity'
import { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { dig, pickup, placeFiller, sealSelf } from './blocks.ts'
import { isHostile, lowHp, visible } from './combat.ts'
import { eat, pickFood } from './eat.ts'
import { equipWeapon, fillerCount, hasShield } from './inventory.ts'
import { goals, goTo } from './move.ts'
import { routeTo } from './route.ts'
import { DIRS, FACES, at, center, feet, isEnclosed, isPassable, isSolid, openings } from './world.ts'

/**
 * 블레이즈 스포너를 작은 방으로 가둔다. 스포너 단은 어느 요새나 5×5칸 바닥에 난간을 두른 같은 모양이고 위와 한쪽 면만 트여 있다.
 * 트인 채로 두면 블레이즈가 4~7칸 밖에 떠서 쏘기만 하지만, 막아 두면 새로 나오는 놈은 검이 닿는 방 안에 갇히고
 * 밖에 있는 놈은 이쪽을 볼 수 없다. cell은 바닥에 몸을 묻고 머리만 방에 내미는 자리로, 여기서 밀폐한 채 방을 두른다.
 */
export interface Den { cell: Vec3; spawner: Vec3 }

const HALF = 2 // 방 안쪽은 스포너에서 가로세로 2칸까지
const HEIGHT = 2 // 블레이즈 키가 1.8이라 2칸이면 딱 맞는다. 스포너 바로 위도 막혀 놓을 벽이 적다
const span = [-2, -1, 0, 1, 2]

/** 방의 벽·바닥·천장을 이루어야 하는 칸 */
export function denShell(spawner: Vec3): Vec3[] {
  const out: Vec3[] = []
  for (const x of span) for (const z of span) out.push(spawner.offset(x, HEIGHT, z), spawner.offset(x, -1, z))
  for (const a of span) for (let y = 0; y < HEIGHT; y++) {
    out.push(spawner.offset(HALF + 1, y, a), spawner.offset(-HALF - 1, y, a), spawner.offset(a, y, HALF + 1), spawner.offset(a, y, -HALF - 1))
  }
  return out
}
const inRoom = (spawner: Vec3, p: Vec3) => Math.abs(p.x - spawner.x) <= HALF && Math.abs(p.z - spawner.z) <= HALF && p.y >= spawner.y && p.y < spawner.y + HEIGHT
/** 벽 칸이 비었을 때 그 너머에서 대신 막아 줄 칸들 */
const beyond = (spawner: Vec3, p: Vec3, shell: Set<string>) => FACES.map((f) => p.plus(f)).filter((q) => !inRoom(spawner, q) && !shell.has(String(q)))
/** 아직 뚫린 칸. 몸을 묻은 자리는 바닥이 빈 것이 당연하므로 빼고, 한 겹 너머에서 막힌 칸도 뺀다. */
export function denGaps(bot: Bot, { cell, spawner }: Den): Vec3[] {
  const cells = denShell(spawner)
  const shell = new Set(cells.map(String))
  return cells.filter((p) => !p.equals(cell) && !isSolid(at(bot, p)) && beyond(spawner, p, shell).some((q) => !isSolid(at(bot, q))))
}
export const inDen = (bot: Bot, den: Den | null) => {
  if (!den) return false
  const f = feet(bot), d = f.minus(den.spawner)
  return f.equals(den.cell) || (Math.abs(d.x) <= HALF && Math.abs(d.z) <= HALF && d.y >= -1 && d.y < HEIGHT)
}
export const atCell = (bot: Bot, den: Den | null) => !!den && feet(bot).equals(den.cell)

/** 맡아 둔 자리가 이 안이면 그리로 가는 중으로 본다 */
const CLAIM_RANGE = 28
/** 방패를 무력화하거나 밀폐를 깨는 적. 이들만은 언제나 적 대응이 맡는다 */
const BREAKERS = new Set(['piglin_brute', 'warden', 'ravager', 'creeper'])
/** 스포너로 다가가는 길에 멀리 있는 적을 쫓아 나가면 엄폐를 버리는 셈이다. 방 밖에서는 코앞의 적만 상대한다. */
export function holding(bot: Bot, den: Den | null, foes: Entity[]): boolean {
  if (!den || bot.health <= lowHp(bot) || foes.some((e) => BREAKERS.has(e.name ?? ''))) return false
  if (inDen(bot, den) && denGaps(bot, den).length === 0) return false
  return bot.entity.position.distanceTo(den.cell) < CLAIM_RANGE && !foes.some((e) => e.position.distanceTo(bot.entity.position) < 3)
}

/** 스포너 옆 바닥 속 네 자리 가운데 가장 가까운 곳 */
export function findDen(ctx: Ctx, spawner: Vec3): Den | null {
  const { bot, memory } = ctx
  const cells = DIRS.map((d) => spawner.plus(d).offset(0, -1, 0)).filter((c) => !memory.banned(c) && at(bot, c)?.diggable !== false)
  cells.sort((a, b) => a.distanceTo(feet(bot)) - b.distanceTo(feet(bot)))
  return cells[0] ? { cell: cells[0], spawner } : null
}

const BUILD_REACH = 5
/** 바닥 속 자리까지 가서 몸을 막고, 그 안에서 방의 뚫린 칸을 메운다. */
export async function buildDen(ctx: Ctx, den: Den) {
  const { bot, log } = ctx
  if (!atCell(bot, den)) await routeTo(ctx, den.cell, den.spawner)
  if (!(await sealSelf(ctx))) throw new SkillFailed('스포너 곁에서 몸을 막지 못함')
  const shell = new Set(denShell(den.spawner).map(String))
  const total = denGaps(bot, den).length
  if (total) log.event('den', { pos: den.cell, gaps: total }, `스포너 방 두르기 (${total}칸, 블록 ${fillerCount(bot)}개)`)
  for (let pass = 0, last = Infinity; pass < 6; pass++) {
    const gaps = denGaps(bot, den)
    if (!gaps.length) break
    if (gaps.length >= last) await ctx.sleep(1000) // 블레이즈가 그 칸에 떠 있으면 서버가 거부한다. 비킬 틈을 준다
    last = gaps.length
    for (const p of gaps) {
      if (eyeTo(bot, p) > BUILD_REACH) continue
      // 방 안에 선 엔더맨의 머리처럼 비키지 않는 것이 있으면 한 겹 바깥에서 막는다
      if (!(await attempt(placeFiller(ctx, p))) && pass >= 2) for (const q of beyond(den.spawner, p, shell)) await plugBeyond(ctx, q, p)
      ctx.progress()
    }
  }
  const left = denGaps(bot, den)
  if (left.length) throw new SkillFailed(`스포너 방에 ${left.length}칸이 남음 ${left.slice(0, 4).join(' ')}`)
  log.event('den', { pos: den.cell }, '스포너 방 완성')
}
/** blocked 칸을 짚지 않고 그 너머 q를 막는다. 짚을 곳이 없으면 이미 놓인 벽 위에 받침을 하나 얹는다. */
async function plugBeyond(ctx: Ctx, q: Vec3, blocked: Vec3) {
  const { bot } = ctx
  const around = FACES.map((f) => q.plus(f)).filter((r) => !r.equals(blocked))
  for (const r of around) {
    if (around.some((n) => isSolid(at(bot, n)))) break
    if (FACES.some((f) => isSolid(at(bot, r.plus(f))))) await attempt(placeFiller(ctx, r))
  }
  await attempt(placeFiller(ctx, q))
}
const eyeTo = (bot: Bot, p: Vec3) => bot.entity.position.offset(0, 1.62, 0).distanceTo(center(p))

const foesNear = (bot: Bot, range: number) => Object.values(bot.entities)
  .filter((e) => isHostile(e) && e.isValid && e.position.distanceTo(bot.entity.position) < range && visible(bot, e))
const HEALTHY = 14

/** 방 안에서 나오는 블레이즈를 잡고 막대를 줍는다. 싸움은 적 대응이 맡고, 여기서는 자리와 체력을 챙긴다. */
export async function holdDen(ctx: Ctx, den: Den, until: () => boolean, maxMs: number) {
  const { bot } = ctx
  for (const end = Date.now() + maxMs; Date.now() < end && !until();) {
    ctx.check()
    ctx.progress()
    if (!inDen(bot, den) || denGaps(bot, den).length) return
    if (isEnclosed(bot)) {
      // 몸을 막은 채 회복하고, 나을 만큼 나으면 방 쪽을 연다
      if (bot.food < 20 && bot.health < 20 && pickFood(bot)) { await attempt(eat(ctx, 20)); continue }
      if (bot.health < HEALTHY && bot.food >= 18) { await ctx.sleep(300); continue }
      await openUp(ctx, den)
    }
    if (foesNear(bot, 8).length) { await ctx.sleep(100); continue }
    await attempt(pickup(ctx, 6, (n) => n === 'blaze_rod', 4000, 'combat'))
    if (bot.food < 18 && pickFood(bot)) await attempt(eat(ctx, 20))
    await equipWeapon(ctx)
    if (hasShield(bot)) bot.activateItem(true)
    try { await ctx.sleep(300) } finally { bot.deactivateItem() }
  }
}

/** 머리를 둘러싼 벽을 헐고 방으로 올라선다. */
async function openUp(ctx: Ctx, den: Den) {
  const { bot } = ctx
  const shell = new Set(denShell(den.spawner).map(String))
  const head = feet(bot).offset(0, 1, 0)
  for (const p of [head.offset(0, 1, 0), ...DIRS.map((d) => head.plus(d))]) {
    if (!p.equals(den.spawner) && !shell.has(String(p)) && !isPassable(at(bot, p))) await attempt(dig(ctx, p))
  }
  await equipWeapon(ctx)
  const spot = DIRS.map((d) => feet(bot).plus(d).offset(0, 1, 0)).find((p) => isPassable(at(bot, p)) && isPassable(at(bot, p.offset(0, 1, 0))))
  if (atCell(bot, den) && spot && openings(bot).length) await attempt(goTo(ctx, new goals.GoalBlock(spot.x, spot.y, spot.z), 3000, 'combat'))
}
