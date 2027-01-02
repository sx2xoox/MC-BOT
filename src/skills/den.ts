import { dropName } from '../core/compat.ts'
import type { Bot } from 'mineflayer'
import type { Entity } from 'prismarine-entity'
import { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { dig, pickup, placeFiller, sealSelf } from './blocks.ts'
import { canHeal, endStandoffs, incoming, isHostile, lowHp, visible } from './combat.ts'
import { eat, pickFood } from './eat.ts'
import { equipWeapon, fillerCount, hasShield } from './inventory.ts'
import { centerOn, goals, goTo } from './move.ts'
import { routeTo } from './route.ts'
import { DIRS, FACES, at, center, feet, isEnclosed, isPassable, isSolid } from './world.ts'

/**
 * 블레이즈 스포너를 작은 방으로 가둔다. 스포너 단은 어느 요새나 5×5칸 바닥에 난간을 두른 같은 모양이고 위와 한쪽 면만 트여 있다.
 * 트인 채로 두면 블레이즈가 4~7칸 밖에 떠서 쏘기만 하지만, 막아 두면 새로 나오는 놈은 검이 닿는 방 안에 갇히고
 * 밖에 있는 놈은 이쪽을 볼 수 없다. cell은 바닥에 몸을 묻고 머리만 방에 내미는 자리로, 여기서 밀폐한 채 방을 두른다.
 */
export interface Den {
  cell: Vec3
  spawner: Vec3
  /** 끝내 못 막아 열어 둔 칸 수와 그때까지 시도한 횟수 */
  slack?: number
  tries?: number
}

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
/** 울타리는 몸만 막고 눈은 못 막는다. 밖의 블레이즈가 그 틈으로 보고 쏘므로 벽으로 치지 않는다. */
const isFence = (b: ReturnType<typeof at>) => !!b?.name.endsWith('_fence')
const isWall = (b: ReturnType<typeof at>) => isSolid(b) && !isFence(b)
const inRoom = (spawner: Vec3, p: Vec3) => Math.abs(p.x - spawner.x) <= HALF && Math.abs(p.z - spawner.z) <= HALF && p.y >= spawner.y && p.y < spawner.y + HEIGHT
/** 벽 칸이 비었을 때 그 너머에서 대신 막아 줄 칸들 */
const beyond = (spawner: Vec3, p: Vec3, shell: Set<string>) => FACES.map((f) => p.plus(f)).filter((q) => !inRoom(spawner, q) && !shell.has(String(q)))
/** 아직 뚫린 칸. 몸을 묻은 자리는 바닥이 빈 것이 당연하므로 빼고, 한 겹 너머에서 막힌 칸도 뺀다. */
export function denGaps(bot: Bot, { cell, spawner }: Den): Vec3[] {
  const cells = denShell(spawner)
  const shell = new Set(cells.map(String))
  return cells.filter((p) => !p.equals(cell) && !isWall(at(bot, p)) && beyond(spawner, p, shell).some((q) => !isWall(at(bot, q))))
    .sort((a, b) => Number(isFence(at(bot, a))) - Number(isFence(at(bot, b)))) // 뻥 뚫린 데부터 막고 울타리는 나중에 바꾼다
}
/** 싸울 만큼 막혔는가. 적이 버티고 선 한두 칸은 봐준다 */
export const denReady = (bot: Bot, den: Den) => denGaps(bot, den).length <= (den.slack ?? 0)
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
  if (inDen(bot, den) && denReady(bot, den)) return false
  return bot.entity.position.distanceTo(den.cell) < CLAIM_RANGE && !foes.some((e) => e.position.distanceTo(bot.entity.position) < 3)
}

/**
 * 막대를 다 모은 뒤 떠난다. 방을 열고 걸어 나가면 밖에서 기다리던 블레이즈와 위더 스켈레톤을 한꺼번에 만난다.
 * 스포너 단 밑은 땅까지 통째로 벽돌 기둥이므로, 그 속 깊은 데의 사방이 막힌 칸으로 파고들어 숨는다.
 */
export async function slipAway(ctx: Ctx, den: Den) {
  const { bot, log } = ctx
  for (let t = 0; t < 40 && !at(bot, feet(bot).offset(0, -1, 0)); t++) await ctx.sleep(100) // 막 접속했으면 둘레가 아직 비어 있다
  const thick = (p: Vec3) => [p, p.offset(0, 1, 0)].every((c) => [c, ...FACES.map((f) => c.plus(f))].every((q) => isWall(at(bot, q)) && at(bot, q)!.diggable))
  const spots: Vec3[] = []
  for (let y = -14; y <= -6; y++) for (const x of span) for (const z of span) { const p = den.spawner.offset(x, y, z); if (thick(p)) spots.push(p) }
  const near = spots.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position)).slice(0, 2)
  for (const p of near) {
    if (!(await attempt(routeTo(ctx, p, undefined, 4)))) continue
    await sealSelf(ctx)
    log.event('den', { pos: p }, `기둥 속으로 내려가 빠져나감 @ ${p}`)
    return
  }
}

/** 스포너 옆 바닥 속 네 자리 가운데 가장 가까운 곳 */
export function findDen(ctx: Ctx, spawner: Vec3): Den | null {
  const { bot, memory } = ctx
  const cells = DIRS.map((d) => spawner.plus(d).offset(0, -1, 0)).filter((c) => !memory.banned(c) && (isPassable(at(bot, c)) || at(bot, c)?.diggable !== false))
  cells.sort((a, b) => a.distanceTo(feet(bot)) - b.distanceTo(feet(bot)))
  return cells[0] ? { cell: cells[0], spawner } : null
}

const BUILD_REACH = 5
/** 적이 비키지 않는 칸은 시도가 쌓일수록 더 봐준다 (3번째부터 2칸, 6번째부터 4칸, 9번째부터 6칸) */
export const allowedSlack = (tries: number) => Math.min(6, Math.floor(tries / 3) * 2)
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
      if (isFence(at(bot, p)) && !(await attempt(dig(ctx, p)))) continue
      // 방 안에 선 엔더맨의 머리처럼 비키지 않는 것이 있으면 한 겹 바깥에서 막는다
      if (!(await attempt(placeFiller(ctx, p))) && pass >= 2) for (const q of beyond(den.spawner, p, shell)) await plugBeyond(ctx, q, p)
      ctx.progress()
    }
  }
  const left = denGaps(bot, den)
  if (left.length) den.tries = (den.tries ?? 0) + 1
  if (left.length && left.length <= allowedSlack(den.tries ?? 0)) {
    den.slack = left.length
    log.event('den', { pos: den.cell, left: left.length }, `적이 버티고 선 ${left.length}칸은 열어 둔 채 시작`)
    return
  }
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
const HEALTHY = 17
const BOLD = 17
let nextTrip = 0
let nextPlug = 0
const rodsNear = (bot: Bot) => Object.values(bot.entities).filter((e) => e.name === 'item' && e.position.distanceTo(bot.entity.position) < 6 && dropName(e) === 'blaze_rod')

/** 방 안에서 나오는 블레이즈를 잡고 막대를 줍는다. 싸움은 적 대응이 맡고, 여기서는 자리와 체력을 챙긴다. */
export async function holdDen(ctx: Ctx, den: Den, until: () => boolean, maxMs: number) {
  const { bot } = ctx
  for (const end = Date.now() + maxMs; Date.now() < end && !until();) {
    ctx.check()
    ctx.progress()
    if (!inDen(bot, den) || !denReady(bot, den)) return
    if (den.slack && Date.now() > nextPlug) {
      nextPlug = Date.now() + 5000
      for (const p of denGaps(bot, den)) if (await attempt(placeFiller(ctx, p))) await equipWeapon(ctx)
      den.slack = denGaps(bot, den).length
    }
    if (isEnclosed(bot)) {
      // 몸을 막은 채 회복하고, 나을 만큼 나으면 방 쪽을 연다
      if (bot.food < 20 && bot.health < 20 && pickFood(bot)) { await attempt(eat(ctx, 20)); continue }
      if (bot.health < HEALTHY && bot.food >= 18) { await ctx.sleep(300); continue }
      await openUp(ctx, den)
    }
    const fire = fireIn(bot, den)
    if (fire && !incoming(bot)) { await attempt(putOut(ctx, fire)); continue }
    const litter = litterIn(bot, den)
    if (litter && (bot.health >= HEALTHY || !canHeal(bot)) && !incoming(bot)) { await attempt(dig(ctx, litter)); endStandoffs(); await equipWeapon(ctx); continue }
    // 적이 끊이지 않으므로 기운이 넉넉하면 틈을 봐서 줍는다
    if (rodsNear(bot).length && (!foesNear(bot, 8).length || (bot.health >= BOLD && Date.now() > nextTrip))) {
      nextTrip = Date.now() + 8000
      await attempt(pickup(ctx, 6, (n) => n === 'blaze_rod', 4000, 'combat'))
    }
    if (!atCell(bot, den)) await regain(ctx, den)
    if (foesNear(bot, 8).length) { await guard(ctx, den, 150); continue }
    if (bot.food < 18 && pickFood(bot)) await attempt(eat(ctx, 20))
    await equipWeapon(ctx)
    await guard(ctx, den, 1000)
  }
}

/** 네더랙에 붙은 불은 꺼지지 않는다. 막대를 주우러 가는 길을 막고 몸에도 옮겨붙는다. */
function fireIn(bot: Bot, { spawner }: Den): Vec3 | undefined {
  for (const x of span) for (let y = 0; y < HEIGHT; y++) for (const z of span) {
    const p = spawner.offset(x, y, z)
    if (at(bot, p)?.name.endsWith('fire') && eyeTo(bot, p) < 4.4) return p
  }
}

/** 방패를 들고 기다린다. 스포너 쪽은 막혀 있으니 그 반대나 가장 가까운 적을 본다. */
async function guard(ctx: Ctx, { cell, spawner }: Den, ms: number) {
  const { bot } = ctx
  const foe = foesNear(bot, 8).sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0]
  await bot.lookAt(foe ? foe.position.offset(0, 1, 0) : center(cell).plus(cell.minus(spawner).scaled(3)).offset(0, 4, 0), true)
  if (hasShield(bot)) bot.activateItem(true)
  try { await ctx.sleep(ms) } finally { bot.deactivateItem() }
}

/** 바닥 속 자리로 돌아간다. 방 한복판에 서면 사방에서 맞지만 거기서는 머리 높이로만 닿는다. 둘레에 쌓인 블록이 막으면 헐고 간다. */
export async function regain(ctx: Ctx, den: Den) {
  const { bot } = ctx
  const home = () => goTo(ctx, new goals.GoalBlock(den.cell.x, den.cell.y, den.cell.z), 3000, 'combat')
  for (let n = 0; n < 6 && !(await attempt(home())); n++) {
    const fire = fireIn(bot, den), litter = litterIn(bot, den)
    if (fire) await attempt(putOut(ctx, fire))
    else if (litter) await attempt(dig(ctx, litter))
    else break
  }
  if (atCell(bot, den)) await attempt(centerOn(ctx, den.cell))
  await equipWeapon(ctx)
}
const putOut = (ctx: Ctx, fire: Vec3) => ctx.guard(ctx.bot.dig(at(ctx.bot, fire)!, true), 2000, '불 끄기')

/** 숨을 때 방 안에 쌓은 블록. 남겨 두면 블레이즈가 그 뒤에서 쏘기만 한다. 서 있는 바닥은 건드리지 않는다. */
function litterIn(bot: Bot, { spawner }: Den): Vec3 | undefined {
  const out: Vec3[] = []
  for (const x of span) for (let y = 0; y < HEIGHT; y++) for (const z of span) {
    const p = spawner.offset(x, y, z)
    const b = at(bot, p)
    // 요새가 지어질 때 이 안쪽은 비어 있다. 벽돌이라도 봇이 막을 때 쓴 것이다
    if (!p.equals(spawner) && isSolid(b) && !p.equals(feet(bot).offset(0, -1, 0)) && eyeTo(bot, p) < 4.4) out.push(p)
  }
  return out.sort((a, b) => eyeTo(bot, a) - eyeTo(bot, b))[0]
}

/** 머리를 둘러싼 벽을 헐고 방 쪽을 연다. */
async function openUp(ctx: Ctx, den: Den) {
  const { bot } = ctx
  const shell = new Set(denShell(den.spawner).map(String))
  const head = feet(bot).offset(0, 1, 0)
  for (const p of [head.offset(0, 1, 0), ...DIRS.map((d) => head.plus(d))]) {
    if (!p.equals(den.spawner) && !shell.has(String(p)) && !isPassable(at(bot, p))) await attempt(dig(ctx, p))
  }
  await equipWeapon(ctx)
}
