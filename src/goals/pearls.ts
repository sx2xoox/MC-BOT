import { dropName } from '../core/compat.ts'
import type { Bot } from 'mineflayer'
import type { Entity } from 'prismarine-entity'
import { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx, type Memory } from '../core/context.ts'
import { nextStage, PEARLS, pearlCount } from '../core/planner.ts'
import { dig, pickup, placeAt, placeFiller, safeToOpen } from '../skills/blocks.ts'
import { attacked, enraged, enragedAtMe, jab, setLuring, swingMs, threats } from '../skills/combat.ts'
import { pourWater } from '../skills/bucket.ts'
import { scoopLater } from '../skills/landing.ts'
import { eat, pickFood } from '../skills/eat.ts'
import { findBlocks } from '../skills/gather.ts'
import { count, equipWeapon, fillerCount, hasShield, snapshot } from '../skills/inventory.ts'
import { centerOn, goals, goTo, nearestStandable, stepTo } from '../skills/move.ts'
import { stockBlades, stockPicks } from '../skills/picks.ts'
import { routeTo } from '../skills/route.ts'
import { badDrop, DIRS, at, clearLine, dimensionOf, feet, isEnclosed, isLava, isPassable, isSolid } from '../skills/world.ts'
import { ROUTE_RANGE, SIGHT, stockUp, travel } from './blazeRods.ts'

const FLOOR = 'warped_nylium'
/** 발판과 지붕에 22개, 주우러 내려갔다 올 때마다 3개 */
const PILLAR_FILLER = 52
const flat = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.z - b.z)

/**
 * 뒤틀린 숲에서 엔더맨을 잡아 진주를 모은다.
 * 엔더맨은 키가 2.9칸이라 3칸 높이의 3x3 발판 밑에 들어오지 못하고, 발판 밖에서는 뛰어올라도 팔(0.83칸)이 가운데까지 닿지 않는다. 이쪽 검은 닿는다.
 */
export async function pearls(ctx: Ctx) {
  const { bot, memory, log } = ctx
  if (isEnclosed(bot)) await jab(ctx)
  // 싸우다 튕겨 나가 못 주운 진주부터 챙긴다
  const calm = !Object.values(bot.entities).some((e) => enraged(e) && e.position.distanceTo(bot.entity.position) < 24)
  const left = calm && !aloft(bot) && Object.values(bot.entities).find((e) => e.name === 'item' && !memory.banned(`drop${e.id}`) && e.position.distanceTo(bot.entity.position) < 24 && isPearl(dropName(e) ?? ''))
  if (left && !(await attempt(pickup(ctx, 24, isPearl, 8000)))) memory.ban(`drop${left.id}`, 60_000)
  // 길에서 화나게 했으면 숨기를 되풀이하지 말고 그 자리에 발판을 쌓아 잡는다
  if (!aloft(bot) && canPerch(ctx) && Object.values(bot.entities).some((e) => enraged(e) && e.position.distanceTo(bot.entity.position) < 16)) {
    memory.hide = feet(bot)
    arrived = true
  }
  if (memory.hide) return settle(ctx, memory.hide)
  await stockPicks(ctx)
  const floor = findBlocks(ctx, [FLOOR], SIGHT, undefined, 4000)
  if (!floor.length) {
    const known = [...memory.forests].filter((p) => !memory.banned(p)).sort((a, b) => flat(a, bot.entity.position) - flat(b, bot.entity.position))[0]
    if (known && flat(known, bot.entity.position) < ROUTE_RANGE) memory.ban(known, 30 * 60_000) // 와 봤는데 없다
    return travel(ctx, known, [FLOOR])
  }
  const spot = await pickSpot(ctx, floor)
  if (!spot) { for (const p of floor) memory.ban(p, 10 * 60_000); throw new SkillFailed('엔더맨을 잡을 만한 터가 없음') }
  if (flat(spot, bot.entity.position) > ROUTE_RANGE) return travel(ctx, spot)
  log.event('forest', { pos: spot }, `뒤틀린 숲 자리로 이동 @ ${spot}`)
  await stockUp(ctx, PILLAR_FILLER)
  memory.hide = spot // 싸우느라 끊겨도 같은 자리로 마저 간다
  arrived = false
  await settle(ctx, spot)
}
let arrived = false
/** 발판 위에 서 있는가 */
const aloft = (bot: Bot) => !!top?.equals(feet(bot))
/** 지금 이 자리에 발판을 쌓아 싸울 수 있는가 */
export const canPerch = ({ bot, memory }: Ctx) => nextStage(snapshot(bot), memory) === 'PEARLS' && bot.health >= 9 && fillerCount(bot) >= 14 && underSky(bot)
const underSky = (bot: Bot) => [2, 3, 4, 5, 6].every((y) => isPassable(at(bot, feet(bot).offset(0, y, 0))))
async function settle(ctx: Ctx, spot: Vec3) {
  const { bot, memory } = ctx
  if (!arrived || flat(spot, bot.entity.position) > 16) {
    // 뒤틀린 숲에는 가스트도 피글린도 나지 않는다. 숲 안에서는 통로를 두르지 않고 걷는 편이 몇 배 빠르다
    const inForest = findBlocks(ctx, [FLOOR], 6, undefined, 1).length > 0 && flat(spot, bot.entity.position) < 64
    // 화난 놈이 남았으면 높이 두 칸짜리 굴로 빠져나간다. 키가 커서 따라 들어오지 못한다
    const chased = Object.values(bot.entities).some((e) => enraged(e) && e.position.distanceTo(bot.entity.position) < 32)
    // 숲은 여러 층이라 한자리에서는 거의 안 보인다. 걷다가 보이면 더 가지 말고 그 자리에 발판을 쌓는다
    let glimpsed = false
    const watch = setInterval(() => { if (!glimpsed && inForest && !chased && flat(spot, bot.entity.position) > 6 && canPerch(ctx) && glimpse(ctx)) { glimpsed = true; bot.pathfinder.setGoal(null) } }, 250)
    let walked = false
    try { walked = inForest && !chased && await attempt(goTo(ctx, new goals.GoalBlock(spot.x, spot.y, spot.z), 30_000)) } finally { clearInterval(watch) }
    if (glimpsed) {
      memory.hide = spot = feet(bot)
      ctx.log.event('forest', { pos: spot }, `걷다가 엔더맨이 보여 여기에 자리 잡음 @ ${spot}`)
      walked = true
    }
    if (!walked && !(await attempt(routeTo(ctx, spot)))) { memory.ban(spot, 10 * 60_000); memory.hide = null; return }
    arrived = true
  }
  await stockBlades(ctx) // 한 자리에서 오래 싸우다 닳기도 한다
  await lure(ctx, spot)
}

const AROUND = [-1, 0, 1]
/** 발판과 지붕을 지을 3x3 안을 막는 블록들. 그 바깥의 턱은 지붕 덕에 딛고 올라와도 팔이 닿지 않으니 상관없다 */
const steps = (bot: Bot, spot: Vec3) => AROUND.flatMap((x) => AROUND.flatMap((z) => [1, 2, 3, 4, 5].map((y) => spot.offset(x, y, z)))).filter((p) => isSolid(at(bot, p)))
/** 둘레 바닥이 꺼져 있으면 밑에 온 놈에게 검이 닿지 않는다 */
const level = (bot: Bot, spot: Vec3) => [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((z) => spot.offset(x * 2, -1, z * 2))).filter((p) => isSolid(at(bot, p))).length >= 8
const clear = (bot: Bot, spot: Vec3) => level(bot, spot) && !steps(bot, spot).length
/** 엔더맨이 걸어올 만큼 바닥이 이어져 있는가 */
const open = (bot: Bot, spot: Vec3) => [-5, 0, 5].flatMap((x) => [-5, 0, 5].map((z) => [1, 0, -1, -2, -3, -4].some((y) => isSolid(at(bot, spot.offset(x, y, z)))))).filter(Boolean).length >= 7
/** 맞으면 몇 칸씩 밀려나므로 그 안에 용암이 있으면 쓰지 않는다 */
const lavaNear = (bot: Bot, spot: Vec3) => [-4, -2, 0, 2, 4].some((x) => [-4, -2, 0, 2, 4].some((z) => [1, 0, -1, -2, -3, -4].some((y) => isLava(at(bot, spot.offset(x, y, z))))))
const SHOVE = [-6, -4, -2, 0, 2, 4, 6]
/** 밀려나 떨어지면 용암에 닿는가. 용암 바다는 블록을 놓을 바닥도 없어 물도 디딤돌도 소용없다 */
export const overLava = (bot: Bot, spot: Vec3) => SHOVE.some((x) => SHOVE.some((z) => {
  for (let y = 1; y > -60; y--) { const b = at(bot, spot.offset(x, y, z)); if (!b || isSolid(b)) return false; if (isLava(b)) return true }
  return false
}))
/** 밀려나면 떨어져 죽을 벼랑이 곁에 있는가 */
const cliffNear = (bot: Bot, spot: Vec3) => [-4, -2, 0, 2, 4].some((x) => [-4, -2, 0, 2, 4].some((z) => badDrop(bot, spot.offset(x, 0, z), 12)))
/** 지금 선 자리에 발판을 쌓으면 눈을 맞출 수 있는 엔더맨이 가까이 있는가 */
function glimpse({ bot, memory }: Ctx): boolean {
  const here = feet(bot), eye = here.offset(0.5, HEIGHT + 1.62, 0.5)
  if (!bot.entity.onGround || memory.usedHides.some((q) => memory.banned(`hide${q}`) && q.distanceTo(here) < 8)) return false
  if (!Object.values(bot.entities).some((e) => e.name === 'enderman' && e.isValid && !enraged(e) && e.position.distanceTo(eye) < 28 && clearLine(bot, eye, face(e)))) return false
  return level(bot, here) && steps(bot, here).length <= 4 && open(bot, here) && !lavaNear(bot, here) && !cliffNear(bot, here) && !overLava(bot, here)
}
/** 이만큼까지는 자리를 옮기느니 치운다 */
const MAX_STEPS = 14

/** 발판을 까는 데와 한 마리를 잡는 데 드는 시간(초) */
const SETUP_S = 10, KILL_S = 12
/** 안 보이는 놈 하나의 값. 크게 잡으면 다른 층에 수십 마리가 숨은 빈자리만 고르게 된다 */
const UNSEEN = 0.08
/** 이보다 먼 자리는 천장까지 올라가 질러가므로 1분이 더 든다 */
const FAR_S = 60

/** 가는 시간까지 쳐서 1초에 가장 많이 잡을 자리. 숲은 여러 층이라 가까이 있어도 바닥에 가려 안 보이곤 하므로, 발판 위에서 보일 수를 직접 센다. */
async function pickSpot(ctx: Ctx, floor: Vec3[]): Promise<Vec3 | undefined> {
  const { bot, memory } = ctx
  const me = bot.entity.position
  memory.usedHides = memory.usedHides.filter((q) => memory.banned(`hide${q}`))
  const men = Object.values(bot.entities).filter((e) => e.name === 'enderman' && e.isValid)
  // 가까운 바닥 4000칸은 둘레 서른 칸도 안 된다. 수십 마리가 모인 데가 80칸 밖에 있어도 모르고 빈자리만 맴돌게 되므로, 엔더맨이 서 있는 둘레도 본다
  const crowd = men.flatMap((e) => [-4, 0, 4].flatMap((x) => [-4, 0, 4].flatMap((z) => [1, 0, -1, -2, -3].map((y) => e.position.floored().offset(x, y, z)).find((p) => at(bot, p)?.name === FLOOR) ?? [])))
  const spots = [...new Map([...floor.filter((_, i) => i % 3 === 0), ...crowd].map((p) => [String(p), p.offset(0, 1, 0)])).values()]
    .filter((p) => !memory.banned(p) && !memory.usedHides.some((q) => q.distanceTo(p) < USED_RADIUS) && [0, 1, 2, 3, 4, 5].every((y) => isPassable(at(bot, p.offset(0, y, 0)))))
    .map((spot) => ({ spot, secs: SETUP_S + flat(spot, me) / 3 + Math.abs(spot.y - me.y) * 1.2 + (flat(spot, me) > ROUTE_RANGE ? FAR_S : 0) }))
    .sort((a, b) => a.secs - b.secs)
  let best: Vec3 | undefined, bestRate = 0
  const far = new Set(crowd.map((p) => String(p.offset(0, 1, 0))))
  for (const [i, { spot, secs }] of [...spots.slice(0, 1200), ...spots.slice(1200).filter((o) => far.has(String(o.spot)))].entries()) {
    if (i % 10 === 9) { ctx.progress(); await ctx.sleep(1) }
    const ledges = steps(bot, spot).length // 자리를 잡고 나서 캐낸다
    if (ledges > 8 || !level(bot, spot) || !open(bot, spot) || lavaNear(bot, spot)) continue
    const eye = spot.offset(0.5, HEIGHT + 1.62, 0.5)
    // 지금은 안 보여도 같은 층에 있으면 곧 걸어 나오곤 한다
    const count = men.reduce((n, e) => n + (e.position.distanceTo(eye) > STARE_RANGE ? 0 : clearLine(bot, eye, face(e)) ? 1 : flat(e.position, spot) < 28 && Math.abs(e.position.y - spot.y) < 8 ? UNSEEN : 0), 0.1)
    // 벼랑 곁은 떨어질 수 있으니 다른 데가 세 배 멀 때나 쓴다
    const rate = count / (secs + ledges * 1.5 + count * KILL_S) / (cliffNear(bot, spot) ? 3 : 1)
    if (rate > bestRate && !overLava(bot, spot)) { best = spot; bestRate = rate }
  }
  if (process.env.DEBUG_BOT) console.debug(`  · 자리 ${best} 초당 ${bestRate.toFixed(3)}마리, 둘레 ${men.length}`)
  return best
}

/** 발밑에 블록을 쌓아 n칸 올라선다. */
/** last를 주면 맨 윗칸은 그 블록으로 놓는다 */
export async function pillar(ctx: Ctx, top: number, last?: string) {
  const { bot } = ctx
  await centerOn(ctx, feet(bot))
  const foot = feet(bot)
  for (let tries = top - feet(bot).y + 5; feet(bot).y < top && tries > 0; tries--) {
    const cell = feet(bot)
    if (flat(cell, foot) > 1) throw new SkillFailed('기둥에서 튕겨 나감')
    for (const y of [2, 3]) if (!isPassable(at(bot, cell.offset(0, y, 0)))) await dig(ctx, cell.offset(0, y, 0))
    bot.setControlState('jump', true)
    try {
      for (let t = 0; t < 20 && bot.entity.position.y < cell.y + 1.05; t++) await ctx.sleep(25)
      await attempt(last && cell.y === top - 1 && count(bot, last) ? placeAt(ctx, cell, last) : placeFiller(ctx, cell))
    } finally { bot.setControlState('jump', false) }
    for (let t = 0; t < 20 && !bot.entity.onGround; t++) await ctx.sleep(25)
  }
  if (feet(bot).y < top) throw new SkillFailed('기둥을 쌓지 못함')
}
const HEIGHT = 3
/** 3x3 발판 한가운데, 봇이 서는 칸 */
let top: Vec3 | null = null
const RIM = [...DIRS, ...DIRS.map((d, i) => d.plus(DIRS[(i + 1) % 4]))]

/** 둘레 두 칸 밖의 땅에 서면 발이 놓일 높이. 여러 군데를 재어 가운데 값을 쓴다 */
function groundAround(bot: Bot, from: Vec3): number {
  const ys = RIM.map((d) => {
    const p = from.offset(d.x * 2, 0, d.z * 2)
    for (let y = 1; y >= -8; y--) if (isSolid(at(bot, p.offset(0, y, 0)))) return p.y + y + 1
    return from.y - 8
  }).sort((a, b) => a - b)
  return Math.min(from.y, ys[ys.length >> 1])
}

/** 발판에 올라선다. 이미 있는 발판이면 빈 테두리 칸으로 올라가고, 없으면 기둥을 쌓고 둘레에 깐다. */
async function climb(ctx: Ctx) {
  const { bot } = ctx
  const old = top
  // 맞아서 테두리로 밀려났을 뿐이면 한 칸 걸어 돌아간다. 그 위에 또 쌓으면 밑에 온 놈에게 검이 닿지 않는다
  if (old && feet(bot).y === old.y && flat(old, feet(bot)) < 2 && isSolid(at(bot, old.offset(0, -1, 0))) && await attempt(stepTo(ctx, old))) return rim(ctx)
  if (old && flat(old, feet(bot)) < 12 && isSolid(at(bot, old.offset(0, -1, 0)))) {
    const hole = DIRS.map((d) => old.plus(d)).find((p) => !isSolid(at(bot, p.offset(0, -1, 0))) && !isSolid(at(bot, p.offset(0, -2, 0))))
    const foot = hole?.offset(0, -HEIGHT, 0)
    if (foot && (feet(bot).equals(foot) || await attempt(goTo(ctx, new goals.GoalBlock(foot.x, foot.y, foot.z), 6000, 'combat')))) {
      await pillar(ctx, old.y)
      await stepTo(ctx, old)
    }
  }
  if (!old || !feet(bot).equals(old)) {
    top = null
    // 쌓다 만 기둥이나 숨으려고 올라선 데서 또 세 칸을 쌓으면 밑에 온 놈에게 검이 닿지 않는다. 둘레 땅에서부터 잰다
    const want = Math.max(groundAround(bot, feet(bot)), feet(bot).y - 4) + HEIGHT
    for (let n = 0; n < 4 && feet(bot).y > want && isSolid(at(bot, feet(bot).offset(0, -2, 0))); n++) {
      if (!(await attempt(dig(ctx, feet(bot).offset(0, -1, 0))))) break
      await ctx.sleep(350)
    }
    if (feet(bot).y < want) await pillar(ctx, want)
    top = feet(bot)
  }
  await rim(ctx)
}
async function rim(ctx: Ctx) {
  if (!top) return
  for (const d of RIM) await attempt(placeFiller(ctx, top.plus(d).offset(0, -1, 0)))
  // 키가 2.9칸이라 두 칸 높이 지붕 밑에는 들어오지 못한다. 옆 턱을 딛고 오거나 순간이동해 와도 가운데까지 팔이 닿지 않는다
  const post = top.plus(RIM[4])
  for (const y of [0, 1, 2]) await attempt(placeFiller(ctx, post.offset(0, y, 0)))
  const roof = [new Vec3(0, 0, 0), ...RIM].map((d) => top!.plus(d).offset(0, 2, 0)).sort((a, b) => a.distanceTo(post) - b.distanceTo(post))
  for (const p of roof) if (!isSolid(at(ctx.bot, p))) await attempt(placeFiller(ctx, p))
}
/** 테두리 한 칸을 헐고 그리로 내려간다. 세 칸이라 다치지 않는다 */
async function descend(ctx: Ctx, toward: Vec3) {
  const { bot } = ctx
  if (!top?.equals(feet(bot))) return
  const exit = DIRS.map((d) => top!.plus(d)).sort((a, b) => flat(a, toward) - flat(b, toward))
    .find((p) => [-2, -3].every((y) => !isSolid(at(bot, p.offset(0, y, 0)))) && isSolid(at(bot, p.offset(0, -HEIGHT - 1, 0))))
  if (!exit) { await dig(ctx, top.offset(0, -1, 0)); top = null; await ctx.sleep(300); return }
  await dig(ctx, exit.offset(0, -1, 0))
  await attempt(stepTo(ctx, exit.offset(0, -HEIGHT, 0)))
}

const gap = (bot: Bot, e: Entity) => {
  const eye = bot.entity.position.offset(0, 1.62, 0)
  const dx = Math.max(0, Math.abs(e.position.x - eye.x) - 0.3), dz = Math.max(0, Math.abs(e.position.z - eye.z) - 0.3)
  return Math.hypot(dx, dz, Math.max(0, e.position.y - eye.y, eye.y - e.position.y - 2.9))
}
const REACH = 2.95
const STARE_RANGE = 48
/** 눈이 마주쳐 화나는 데 0.25초가 걸린다 */
const STARE_MS = 400
/** 사이에 무엇이 가렸는지 몇 번을 쳐다봐도 모르는 놈이 있다. 그런 놈만 보고 있으면 1분씩 헛되이 선다 */
const MAX_STARES = 4
/** 보이는 엔더맨이 이만큼 없으면 자리를 옮긴다 */
const EMPTY_MS = 7000
const MAX_CALLED = 3
const USED_RADIUS = 14
const USED_MS = 2 * 60_000
const CALM_HP = 14
/** 화나게 한 놈이 발판까지 오는 데 이보다 오래 걸리면 못 오는 것으로 친다 */
const COMING_MS = 12_000
/** 코앞의 놈이 덤벼 오기를 방패를 들고 기다리는 시간 */
const RUSH_MS = 6000
/** 아래 턱에서 올라오지 못하는 놈은 이만큼만 기다린다 */
const STUCK_BELOW_MS = 20_000
/** 엔더맨은 돌아다니므로 떠난 자리도 얼마 뒤에는 다시 쓸 만하다 */
const moveOn = (memory: Memory, cell: Vec3) => { memory.usedHides.push(cell); memory.ban(`hide${cell}`, USED_MS); memory.hide = null }
const face = (e: Entity) => e.position.offset(0, 2.55, 0)
const isPearl = (n: string) => n === 'ender_pearl'

/** 기둥 위에서 눈을 맞춰 불러들이고, 밑에 온 놈을 내리친다. */
async function lure(ctx: Ctx, cell: Vec3) {
  const { bot, memory, log } = ctx
  const have = () => pearlCount(snapshot(bot))
  const leave = (why: string) => { log.event('forest', { pos: cell }, `${why} 자리를 옮김`); moveOn(memory, cell) }
  let guarding = false
  let noted = 0, lastSwing = 0, lastSeen = Date.now()
  const stared = new Map<number, number>(), stares = new Map<number, number>(), hits = new Map<number, number>()
  const angrySince = new Map<number, number>()
  let rushed = { at: Date.now(), health: bot.health }
  const from = have()
  try {
    for (const end = Date.now() + 60_000; Date.now() < end && have() < PEARLS;) {
      ctx.check(); ctx.progress(); setLuring(2000)
      const men = Object.values(bot.entities).filter((e) => e.name === 'enderman' && e.isValid)
      if (process.env.DEBUG_BOT && Date.now() > noted + 700) { noted = Date.now(); console.debug(`  · HP ${bot.health.toFixed(0)} ${feet(bot)} ` + men.filter((e) => enraged(e) || e.position.distanceTo(bot.entity.position) < 6).map((e) => `${enraged(e) ? '화남' : ''}${e.position.minus(bot.entity.position).toArray().map((n) => n.toFixed(1))}`).join(' ')) }
      // 발판을 벗어나 있을 때 얌전한 놈을 건드리면 맨땅에서 3초 만에 죽는다
      const close = men.filter((e) => gap(bot, e) <= REACH && (aloft(bot) || enraged(e))).sort((a, b) => (hits.get(b.id) ?? 0) - (hits.get(a.id) ?? 0) || gap(bot, a) - gap(bot, b))[0] // 치던 놈부터 마저 잡는다
      if (close) {
        lastSeen = Date.now()
        // 발판 위로 순간이동해 온 놈은 이쪽도 때린다. 방패를 든 채 친다
        const beside = enraged(close) && close.position.y > bot.entity.position.y - 1.5
        if (beside !== guarding && (!beside || hasShield(bot))) { if (beside) bot.activateItem(true); else bot.deactivateItem(); guarding = beside }
        // 눈을 보며 때리면 순간이동으로 달아나므로 발치를 본다
        await bot.lookAt(close.position.offset(0, 0.3, 0), true)
        if (Date.now() - lastSwing >= swingMs(bot)) { await equipWeapon(ctx); bot.attack(close); hits.set(close.id, (hits.get(close.id) ?? 0) + 1); lastSwing = Date.now(); attacked.set(close.id, lastSwing) }
        await ctx.sleep(50)
        continue
      }
      // 맨땅에서 코앞까지 온 놈을 두고 기둥을 쌓으면 등 뒤에서 맞는다. 방패를 그쪽으로 들고 팔이 닿기를 기다린다
      const rush = aloft(bot) || !hasShield(bot) ? [] : men.filter((e) => enraged(e) && e.position.distanceTo(bot.entity.position) < 5 && Math.abs(e.position.y - bot.entity.position.y) < 1.5)
      // 구덩이에 끼어 코앞에서 오지 못하는 놈도 있다. 맞지도 않고 시간이 가면 기둥을 쌓는다
      if (!rush.length || bot.health < rushed.health) rushed = { at: Date.now(), health: bot.health }
      if (rush.length && Date.now() - rushed.at < RUSH_MS) {
        lastSeen = Date.now()
        if (!guarding) { bot.activateItem(true); guarding = true }
        await bot.lookAt(rush.reduce((sum, e) => sum.plus(e.position), new Vec3(0, 0, 0)).scaled(1 / rush.length).offset(0, 0.3, 0), true)
        await ctx.sleep(50)
        continue
      }
      if (guarding) { bot.deactivateItem(); guarding = false }
      // 구덩이에 빠져 오지 못하는 놈을 마냥 기다리지 않는다
      for (const e of men) if (!enraged(e)) angrySince.delete(e.id); else if (!angrySince.has(e.id)) angrySince.set(e.id, Date.now())
      // 발판 밑에 와 있는 놈은 아무리 오래 버텨도 곁에 있는 것이다. 그때 내려가면 둘러싸여 죽는다
      const under = (e: Entity) => flat(e.position, bot.entity.position) < 9 && Math.abs(e.position.y - bot.entity.position.y) < (Date.now() - angrySince.get(e.id)! < STUCK_BELOW_MS ? 6 : 4.5)
      // 홀로 남아 20초 넘게 다가오지도 못하면 내려가 상대하는 편이 낫다. 방패가 있으면 하나는 막아 낸다
      const fury = men.filter((e) => enraged(e) && e.position.distanceTo(bot.entity.position) < 16)
      const lone = fury.length === 1 && bot.health >= 17 && hasShield(bot) && Date.now() - angrySince.get(fury[0].id)! > STUCK_BELOW_MS
      const angry = !lone && men.some((e) => enraged(e) && (under(e) || (e.position.distanceTo(bot.entity.position) < 24 && Date.now() - angrySince.get(e.id)! < COMING_MS)))
      const drop = Object.values(bot.entities).find((e) => e.name === 'item' && !memory.banned(`drop${e.id}`) && e.position.distanceTo(bot.entity.position) < 7 && isPearl(dropName(e) ?? ''))
      if (drop && !angry) {
        await descend(ctx, drop.position)
        await attempt(pickup(ctx, 8, isPearl, 6000, 'combat')); await ctx.sleep(50); continue }
      if (!top?.equals(feet(bot))) {
        if (!angry && !(top && flat(top, feet(bot)) < 12) && !clear(bot, feet(bot))) { // 화난 놈이 있으면 자리를 고를 틈이 없다
          const here = feet(bot), near = steps(bot, here)
          if (level(bot, here) && near.length <= MAX_STEPS) {
            for (const p of near.sort((a, b) => b.y - a.y)) if (safeToOpen(ctx, p)) await attempt(dig(ctx, p))
            if (!here.equals(feet(bot))) continue
          }
          if (!clear(bot, here)) {
            const spot = nearestStandable(bot, 14, (p) => p.y <= cell.y + 4 && clear(bot, p))
            if (!spot || !(await attempt(goTo(ctx, new goals.GoalBlock(spot.x, spot.y, spot.z), 10_000, 'combat')))) { leave('둘레가 막혀'); return }
          }
        }
        await climb(ctx); if (process.env.DEBUG_BOT) console.debug(`  · 기둥 위 ${feet(bot)}`); continue }
      if (!angry && (bot.food < 18 || (bot.food < 20 && bot.health < CALM_HP)) && pickFood(bot)) { await attempt(eat(ctx, 20)); continue }
      // 배가 차 있으면 금방 낫는다. 그때까지는 새로 부르지 않는다
      if (!angry && bot.health < CALM_HP && bot.food >= 18) { lastSeen = Date.now(); await ctx.sleep(200); continue }
      const eye = bot.entity.position.offset(0, 1.62, 0)
      const target = men.filter((e) => !enraged(e) && (stares.get(e.id) ?? 0) < MAX_STARES && e.position.distanceTo(eye) < STARE_RANGE && clearLine(bot, eye, face(e)))
        .sort((a, b) => a.position.distanceTo(eye) - b.position.distanceTo(eye))[0]
      if (target || angry) lastSeen = Date.now()
      // 불러 놓은 놈이 오는 동안에도 몸이 성하면 몇 마리까지는 더 부른다. 발판 위에서는 밑에 온 놈이 닿지 못한다
      const called = men.filter((e) => enraged(e) && e.position.distanceTo(bot.entity.position) < 24).length
      if (target && (!angry || (!drop && called < MAX_CALLED && bot.health >= 17)) && Date.now() > (stared.get(target.id) ?? 0)) {
        stared.set(target.id, Date.now() + 3000)
        stares.set(target.id, (stares.get(target.id) ?? 0) + 1)
        for (const t = Date.now() + STARE_MS; Date.now() < t && target.isValid;) { await bot.lookAt(face(target), true); await ctx.sleep(50) }
      }
      await bot.lookAt(eye.offset(0.01, -1, 0.01), true) // 눈을 떼야 다가온다
      await ctx.sleep(angry ? 50 : 200)
      if (Date.now() - lastSeen > EMPTY_MS) { leave(`보이는 엔더맨이 없어(둘레 ${men.length})`); return }
    }
  } finally { if (guarding) bot.deactivateItem(); if (!memory.hide) setLuring(0) } // 잠깐 끊긴 것이면 곧 돌아와 기둥에 다시 오른다
  if (have() === from) memory.dryLures = memory.dryLures + 1
  else memory.dryLures = 0
  // 화난 놈들이 밑에서 기다리는데 내려가면 둘러싸여 몇 초 만에 죽는다
  const waiting = Object.values(bot.entities).filter((e) => enraged(e) && flat(e.position, bot.entity.position) < 9 && Math.abs(e.position.y - bot.entity.position.y) < 4.5).length > 1
  if (memory.dryLures >= (waiting ? 4 : 2)) { memory.dryLures = 0; moveOn(memory, cell) }
}

/** 기둥을 쌓아 화난 엔더맨을 피할 수 있는 자리에 서 있는가. 둘레에 한 칸 넘는 턱이 있으면 딛고 올라와 때린다 */
export const canStandOff = ({ bot }: Ctx) => {
  const f = feet(bot)
  return bot.entity.onGround && fillerCount(bot) >= STAND + 2 && underSky(bot) && !cliffNear(bot, f) &&
    !AROUND.some((x) => AROUND.some((z) => isSolid(at(bot, f.offset(x, 1, z)))))
}
const STAND = 4
/** 이 놈들은 세 칸 위에 선 것을 때리지 못한다. 쏘는 놈이 섞이면 기둥 위가 더 위험하다 */
const GROUNDED = /^(hoglin|zoglin|wither_skeleton|zombified_piglin)$/
const SAFE_UP = 3
/** 호글린을 만나 숨으면 15초씩 갇혀 있다 나와 또 만난다. 세 칸만 올라서면 다치지 않고 내려다보며 잡는다 */
export const canLookDown = ({ bot, memory }: Ctx) => {
  const foes = threats(bot), f = feet(bot)
  return dimensionOf(bot) === 'the_nether' && !memory.den && !memory.banned('lookDown') && bot.entity.onGround && fillerCount(bot) >= 12 &&
    foes.some((e) => e.name === 'hoglin' || e.name === 'zoglin' || e.name === 'wither_skeleton') && foes.every((e) => GROUNDED.test(e.name ?? '') && e.position.distanceTo(bot.entity.position) > 2.5) &&
    !cliffNear(bot, f) && [2, 3, 4].every((y) => isPassable(at(bot, f.offset(0, y, 0))) || safeToOpen({ bot } as Ctx, f.offset(0, y, 0)))
}
export async function lookDown(ctx: Ctx) {
  const { bot, memory } = ctx
  const foot = feet(bot), goal = foot.y + SAFE_UP + Math.max(...AROUND.flatMap((x) => AROUND.map((z) => [2, 1, 0].find((y) => isSolid(at(bot, foot.offset(x, y - 1, z)))) ?? 0)))
  const health = bot.health
  ctx.log.event('perch', { pos: foot }, `기둥에 올라 ${threats(bot)[0]?.name}을(를) 상대함`)
  let last = 0, seen = Date.now(), struck = Date.now()
  if (!(await attempt(pillar(ctx, goal)))) { memory.ban('lookDown', 15_000); return }
  for (const end = Date.now() + 40_000; Date.now() < end && feet(bot).y >= goal;) {
    ctx.check(); ctx.progress()
    const foes = Object.values(bot.entities).filter((e) => e.isValid && GROUNDED.test(e.name ?? '') && (e.name !== 'zombified_piglin' || threats(bot).includes(e)) && e.position.distanceTo(bot.entity.position) < 12)
    if (foes.length) seen = Date.now()
    // 쏘는 놈이 왔거나, 곁에 오지 않는 놈을 기다리고 있으면 그만둔다
    if (Date.now() - seen > 1000 || Date.now() - struck > 8000 || threats(bot).some((e) => !GROUNDED.test(e.name ?? '')) || bot.health < health - 6) break
    const close = foes.filter((e) => gap(bot, e) <= REACH).sort((a, b) => gap(bot, a) - gap(bot, b))[0]
    if (close && Date.now() - last >= swingMs(bot)) {
      await equipWeapon(ctx)
      await bot.lookAt(close.position.offset(0, 0.8, 0), true)
      bot.attack(close)
      last = struck = Date.now(); attacked.set(close.id, last)
    }
    await ctx.sleep(50)
  }
  if (Date.now() - struck > 8000) memory.ban('lookDown', 20_000)
}
/**
 * 물을 옆 칸에 부어 다가오지 못하게 해 두고 그 틈에 기둥을 쌓아 올라선다. 엔더맨은 키가 2.9칸이라 네 칸 위에는 팔이 닿지 않지만 이쪽 검은 닿는다.
 * 물을 걷고 나서 쌓으면 그 2초 사이에 둘에게 맞아 죽는다.
 */
export async function standOff(ctx: Ctx, over: () => boolean) {
  const { bot } = ctx
  const foot = feet(bot)
  // 둘레에서 가장 높은 땅에 선 놈의 정수리(2.9칸)보다 높아야 한다
  const near = [-2, -1, 0, 1, 2]
  const ground = Math.max(...near.flatMap((x) => near.map((z) => [2, 1, 0].find((y) => isSolid(at(bot, foot.offset(x, y - 1, z)))) ?? 0)))
  const goal = foot.y + ground + STAND - 1
  const side = DIRS.map((d) => foot.plus(d)).find((p) => at(bot, p)?.name === 'air' && isSolid(at(bot, p.offset(0, -1, 0))))
  const wet = !!side && count(bot, 'water_bucket') > 0 && await attempt(pourWater(ctx, side))
  ctx.log.event('standoff', { pos: foot, wet }, `기둥 위에서 엔더맨을 상대함${wet ? ' (둘레에 물)' : ''}`)
  try {
    // 물이 퍼지기 전에 한 대 맞고 밀려나기 쉽다. 밀려난 자리에서 다시 쌓는다
    for (let n = 0; n < 3 && feet(bot).y < goal; n++) await attempt(pillar(ctx, goal))
    if (feet(bot).y < goal) throw new SkillFailed('엔더맨을 피할 기둥을 쌓지 못함')
    let last = 0, seen = Date.now()
    for (const end = Date.now() + 45_000; Date.now() < end && Date.now() - seen < 4000 && !over() && feet(bot).y >= goal;) {
      ctx.check(); ctx.progress()
      const men = Object.values(bot.entities).filter((e) => e.isValid && enragedAtMe(e) && e.position.distanceTo(bot.entity.position) < 20)
      if (men.length) seen = Date.now()
      const close = men.filter((e) => gap(bot, e) <= REACH).sort((a, b) => gap(bot, a) - gap(bot, b))[0]
      if (close && Date.now() - last >= swingMs(bot)) {
        await equipWeapon(ctx)
        await bot.lookAt(close.position.offset(0, 0.3, 0), true)
        bot.attack(close)
        last = Date.now(); attacked.set(close.id, last)
      } else if (!close) await bot.look(bot.entity.yaw, -1.5, true)
      await ctx.sleep(50)
    }
  } finally { if (wet) scoopLater(bot, side!) }
}
