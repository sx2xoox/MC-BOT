import type { Bot } from 'mineflayer'
import { meta } from '../core/compat.ts'
import type { Entity } from 'prismarine-entity'
import { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { crystalsLeft, fillerShort, menaced, shootCrystal, shootable, shotHere, sitOut } from './crystals.ts'
import { cookRaw, rawCount } from './getFood.ts'
import { isBed } from '../core/items.ts'
import { dig, inReach, placeAt, placeFiller } from '../skills/blocks.ts'
import { reclaimWater } from '../skills/bucket.ts'
import { craft, reclaimStations } from '../skills/craft.ts'
import { smelt } from '../skills/smelt.ts'
import { enraged, enragedAtMe, setBracing, setLuring, swingMs, threats } from '../skills/combat.ts'
import { leap } from '../skills/leap.ts'
import { hasPick, stockPicks } from '../skills/picks.ts'
import { escapeSmoke, smokeNear, inSmoke } from '../skills/smoke.ts'
import { eat, pickFood } from '../skills/eat.ts'
import { findBlocks } from '../skills/gather.ts'
import { count, equip, equipToolFor, equipWeapon, fillerCount, find, hasShield } from '../skills/inventory.ts'
import { centerOn, goals, goTo, stepTo } from '../skills/move.ts'
import { pillar } from './pearls.ts'
import { tunnelTo } from '../skills/tunnel.ts'
import { scavenge } from '../skills/route.ts'
import { runStraight } from '../skills/run.ts'
import { isEnclosed, at, DIRS, dimensionOf, feet, isPassable, isSolid } from '../skills/world.ts'

/** 드래곤의 상태 번호(메타데이터 16번) */
const SITTING = new Set([5, 6, 7])
/**
 * 앉은 동안 50 넘게 다치면 날아오른다. 그 직전까지 검으로 깎아 두고 침대는 마지막에 몰아 터뜨려야 한 번 앉았을 때 가장 많이 깎는다.
 * 수정이 남아 있으면 날아다니는 사이에 도로 다 낫는다.
 */
const SIT_LIMIT = 50, SWORD_DAMAGE = 7
/** 포효는 2초 이어진다. 불을 뿜기 전에 터뜨리기 시작한다 */
const ROAR_MS = 1600
const STRAFE = 1, LANDING = 3, BREATH = 5, SCAN = 6, ROAR = 7
const phaseOf = (e: Entity) => Number(meta(e, 16) ?? 0)
const healthOf = (e: Entity) => Number(meta(e, 9) ?? 200)
/** 머리는 몸 한가운데서 이만큼 앞에 있고, 앉으면 지면에서 한 칸 반쯤 위에 온다 */
const NECK = 6.5
/** 드래곤이 내려앉기를 기다리는 거리. 불을 뿜어도 연기가 닿지 않고, 드래곤이 봇을 찾는 20칸 안이다 */
const WAIT_RADIUS = 17
/** 폭발 하나가 준 피해 뒤 10틱 동안은 더 맞지 않는다 */
const BED_GAP_MS = 520
/** 날아오른 드래곤의 머리가 이보다 멀어지면 남은 침대는 다음 착지를 위해 아낀다 */
const WORTH = 7

/**
 * 봇을 알아본 드래곤. 서버는 드래곤이 봇을 볼 수 있는지 처음 한 번만 따지고 그 답을 끝까지 쓴다.
 * 첫 착지 때 벽에 가려 있으면 그 뒤로 영영 봇을 못 봐 돌아앉지도 않고 5초 만에 떠나므로, 그때만은 트인 데 서 있는다.
 */
let noticedBy = -1
const dragonOf = ({ bot }: Ctx) => Object.values(bot.entities).find((e) => e.name === 'ender_dragon' && e.isValid)

const PERCHED = 5
/** 섬 바닥은 이보다 높지 않다. 그 위의 엔드 돌은 봇이 쌓은 것이다 */
const ISLAND_TOP = 72
/**
 * 탑 옆에 쌓은 기둥이나 허공에 놓은 블록 위에 남았으면 걸어서는 못 내려온다. 높은 데서 길을 찾으면 다리를 놓아 가며
 * 헤매고, 거기 브레스가 깔리면 피할 데도 없다. 기둥은 캐며 내려오고, 허공이면 떨어지며 물로 받는다.
 */
async function getDown(ctx: Ctx, column: boolean) {
  const { bot } = ctx
  for (let n = 0; n < 60; n++) {
    const under = feet(bot).offset(0, -1, 0), b = at(bot, under)
    if (!bot.entity.onGround || !b || !isSolid(b) || (b.name === 'end_stone' ? under.y <= ISLAND_TOP : /obsidian|bedrock/.test(b.name)) || Math.hypot(under.x, under.z) > 60) return
    const depth = (p: Vec3) => { for (let k = 1; k < 80; k++) if (isSolid(at(bot, p.offset(0, -k, 0)))) return k; return 0 }
    const drop = depth(under), floats = drop >= PERCHED
    if (!floats && !(column && drop === 1 && DIRS.filter((v) => { const k = depth(under.plus(v)); return !k || k >= PERCHED }).length >= 3)) return
    if (!drop || (floats && !count(bot, 'water_bucket'))) return
    if (!n) ctx.log.event('descend', { drop, pos: under }, floats ? `허공의 블록에서 내려감 (${drop}칸)` : '기둥을 캐며 내려감')
    if (await leap(ctx)) return
    await centerOn(ctx, feet(bot))
    await equipToolFor(ctx, b)
    await ctx.guard(bot.dig(b, true), 15_000, '발밑 캐기')
    for (let t = 0; t < 100 && (!bot.entity.onGround || feet(bot).y > under.y); t++) { ctx.progress(); await ctx.sleep(50) }
  }
}

/** 구덩이 속이면 딛고 나갈 높이. 네 쪽 모두 두 칸 넘게 높아야 구덩이다 */
function pitTop(bot: Bot): number | undefined {
  const f = feet(bot)
  const tops = DIRS.map((v) => {
    let top = f.y
    for (const n of [1, 2, 3, 4]) for (let k = 12; k >= 0; k--) if (isSolid(at(bot, f.plus(v.scaled(n)).offset(0, k, 0)))) { top = Math.max(top, f.y + k + 1); break }
    return top
  })
  const low = Math.min(...tops)
  return low - f.y >= 2 ? low : undefined
}
/** 블록을 캐다 판 구덩이에서 나온다. 드래곤은 봇이 보이지 않으면 쏘지도 내려앉지도 않고 몇 분이고 맴돈다 */
async function climbOut(ctx: Ctx): Promise<boolean> {
  const { bot } = ctx
  const top = pitTop(bot)
  if (top === undefined || ctx.memory.banned('pit')) return false
  const from = feet(bot)
  ctx.log.event('pit', { pos: from, top }, `구덩이에서 나옴 (${top - from.y}칸)`)
  await attempt((async () => { await centerOn(ctx, from); await pillar(ctx, top) })())
  if (feet(bot).y < top - 1) {
    const r = Math.hypot(from.x, from.z) || 1
    await attempt(tunnelTo(ctx, from.offset(Math.round(from.x / r * 12), 10, Math.round(from.z / r * 12)), 2, { maxSteps: 16 }))
  }
  if (feet(bot).y <= from.y) ctx.memory.ban('pit', 20_000)
  return true
}

const MIN_FILLER = 24
export async function dragon(ctx: Ctx) {
  const { bot, memory } = ctx
  lowerGaze(bot)
  if (inSmoke(bot)) { await escapeSmoke(ctx, bot.health > RUN_HP && Math.hypot(bot.entity.position.x, bot.entity.position.z) < WAIT_RADIUS + 6); return }
  if (await sitOut(ctx)) return
  await getDown(ctx, !shotHere(ctx)) // 화살이 남았어도 여기서 쏠 것이 없으면 내려간다
  if (!threats(bot).length && !menaced(bot) && await reclaimWater(ctx)) return
  // 굽다가 연기에 끊겼으면 화로 속의 고기부터 꺼낸다
  memory.stations = memory.stations.filter((st) => inReach(ctx, st.pos))
  if (memory.stations.length) await attempt(reclaimStations(ctx))
  // 날고기로는 몇 번 다치면 동난다. 드래곤이 잘 오지 않는 섬 바깥에 있을 때 구워 둔다
  if (Math.hypot(bot.entity.position.x, bot.entity.position.z) > 70 && rawCount(ctx) >= 4 && count(bot, 'furnace') && !memory.banned('cook') && !threats(bot).length && !menaced(bot)) {
    await attempt(cookRaw(ctx))
    memory.ban('cook', 10 * 60_000)
    return
  }
  if (!menaced(bot) && await climbOut(ctx)) return
  // 방패 하나는 드래곤전 중간에 부서진다. 철이 남았으면 드래곤이 멀 때 다시 만든다
  const far = dragonOf(ctx)
  if (!hasShield(bot) && !memory.banned('shield') && count(bot, (n) => n.endsWith('_planks')) >= 6 && (count(bot, 'iron_ingot') || (count(bot, 'raw_iron') && count(bot, 'furnace') && count(bot, 'coal')))
    && !threats(bot).length && !menaced(bot) && !(far && SITTING.has(phaseOf(far)))) {
    memory.ban('shield', 2 * 60_000)
    await attempt((async () => { if (!count(bot, 'iron_ingot')) await smelt(ctx, 'raw_iron', 1); await craft(ctx, 'shield') })())
    return
  }
  // 곡괭이 없이는 엔드 돌 한 칸에 15초가 걸려 블록을 못 모으고, 그러면 드래곤이 앉아도 다가가지 못한다
  if (!hasPick(bot) && !memory.banned('endPick') && !threats(bot).length && !menaced(bot) && !(far && SITTING.has(phaseOf(far)))) {
    memory.ban('endPick', 30_000)
    await attempt(stockPicks(ctx))
    if (hasPick(bot)) return
  }
  const rim = fountain(ctx)
  // 드래곤이 내려앉은 동안은 드래곤이 먼저다. 그 밖에는 수정부터 없앤다
  const d = dragonOf(ctx)
  // 칠 자리가 아직 없으면 내려앉아 있는 동안에도 수정을 쏘는 편이 낫다
  // 침대를 아낄 때는 드래곤이 앉아 있는 50초가 수정을 깨고 블록을 모으기에 가장 안전하다
  const down = !!d && !sparing(bot, d) && (SITTING.has(phaseOf(d)) || phaseOf(d) === LANDING) && !(rim && fillerCount(bot) < 3 && !built(bot, postFor(EAST, rim.y + 2)))
  // 쌓을 블록이 없으면 탑에 오르지도 벽을 세우지도 못해, 드래곤이 앉아도 구경만 한다
  const short = shootable(ctx) ? 0 : fillerShort(ctx)
  if (rim && !down && (fillerCount(bot) < MIN_FILLER || short) && !memory.banned('scavenge') && !menaced(bot) && !inSmoke(bot)) {
    let cut = false // 드래곤 때문에 멈췄으면 지나간 뒤에 바로 다시 나선다
    if (!(await scavenge(ctx, Math.max(short, MIN_FILLER * 2), () => (cut ||= menaced(bot) || inSmoke(bot)))) && !cut) memory.ban('scavenge', 30_000)
    if (cut && menaced(bot)) await ctx.sleep(300)
    return
  }
  if (rim && shootable(ctx) && !(down && built(bot, postFor(EAST, rim.y + 2)))) return shootCrystal(ctx)
  if (!rim || Math.hypot(bot.entity.position.x, bot.entity.position.z) > WAIT_RADIUS + 6) return approach(ctx)
  await fight(ctx, rim.y + 2)
}

/** 남은 수정이 도로 채울 테니 침대를 아낄 때인가. 한 번 앉은 동안 세 개까지 터뜨릴 수 있으니 그것으로 끝나면 쓴다 */
const sparing = (bot: Bot, d: Entity) => crystalsLeft(bot) > 0 && healthOf(d) > Math.min(count(bot, isBed), 3) * 40

/** 섬 가운데로 간다. 트였으면 곧장 달리고, 흑요석 발판이 땅속에 묻혔으면 계단으로 뚫고 올라가며, 허공이면 다리를 놓는다. */
async function approach(ctx: Ctx) {
  const { bot } = ctx
  const p = feet(bot)
  // 가운데를 가로지르면 드래곤에게 받힌다. 지금 있는 쪽 둘레까지만 가고, 나머지는 둘레를 돈다
  const r = Math.hypot(p.x, p.z), ring = new Vec3(p.x / r * WAIT_RADIUS, 0, p.z / r * WAIT_RADIUS)
  if (await runStraight(ctx, ring) > 6) return
  const roof = Array.from({ length: 16 }, (_, k) => k + 2).some((k) => isSolid(at(bot, p.offset(0, k, 0))))
  const from = feet(bot), left = Math.hypot(from.x - ring.x, from.z - ring.z), share = Math.min(1, 14 / Math.max(1, left))
  const next = new Vec3(Math.round(from.x + (ring.x - from.x) * share), from.y, Math.round(from.z + (ring.z - from.z) * share))
  if (!roof && (await attempt(goTo(ctx, new goals.GoalNearXZ(next.x, next.z, 3), 6000)))) return
  await attempt(tunnelTo(ctx, next.offset(0, roof ? 12 : 0, 0), 2, { maxSteps: 16 }))
}

/** 걸을 때 앞을 보면 엔더맨과 눈이 마주친다. 걷는 방향은 좌우 각도로만 정해지므로 고개를 숙이고 걷는다 */
const lowered = new WeakSet<Bot>()
function lowerGaze(bot: Bot) {
  if (lowered.has(bot)) return
  lowered.add(bot)
  const look = bot.look.bind(bot)
  bot.look = (yaw, pitch, force) => look(yaw, pitch === 0 && dimensionOf(bot) === 'the_end' ? -0.8 : pitch, force)
  if (process.env.DEBUG_BOT) traceAnger(bot)
}

/** 엔더맨이 왜 화났는지: 화나기 직전 0.5초 동안 시선이 그 눈에서 얼마나 벗어나 있었나 */
function traceAnger(bot: Bot) {
  const history: { eye: Vec3; yaw: number; pitch: number }[] = []
  const mad = new Set<number>()
  bot.on('physicsTick', () => {
    const e = bot.entity
    if (!e || dimensionOf(bot) !== 'the_end') return
    history.push({ eye: e.position.offset(0, 1.62, 0), yaw: e.yaw, pitch: e.pitch })
    if (history.length > 12) history.shift()
  })
  // 맞고도 적을 못 알아보는 일이 있어, 때린 놈이 이쪽에는 어떻게 보이는지 남긴다
  bot._client.on('damage_event', (p: { entityId: number; sourceCauseId: number }) => {
    const m = p.entityId === bot.entity?.id ? bot.entities[p.sourceCauseId - 1] : undefined
    if (m?.name === 'enderman') console.debug(`  · 때린 엔더맨 ${m.id} ${m.position.distanceTo(bot.entity.position).toFixed(1)}칸 (${m.position.floored()}) 유효 ${m.isValid} 표시 ${JSON.stringify((m.metadata as unknown[])?.slice(16))} 위협 ${threats(bot).some((e) => e.id === m.id)}`)
  })
  bot.on('entityUpdate', (m: Entity) => {
    if (m.name !== 'enderman' || enraged(m) === mad.has(m.id)) return
    if (!enraged(m)) { mad.delete(m.id); return }
    mad.add(m.id)
    const off = history.map(({ eye, yaw, pitch }) => {
      const d = m.position.offset(0, 2.55, 0).minus(eye), n = d.norm()
      const dot = (-Math.sin(yaw) * Math.cos(pitch) * d.x + Math.sin(pitch) * d.y - Math.cos(yaw) * Math.cos(pitch) * d.z) / n
      return `${Math.acos(Math.min(1, dot)).toFixed(2)}/${Math.sqrt(0.05 / n).toFixed(2)}`
    })
    console.debug(`  · 엔더맨 ${m.id} 화남${enragedAtMe(m) ? '(나에게)' : ''} ${m.position.distanceTo(bot.entity.position).toFixed(0)}칸 고개 ${bot.entity.pitch.toFixed(2)} 벗어난 각도/한계 ${off.join(' ')}`)
  })
}

/** 분수의 테두리 높이. 가운데 기둥(4칸) 꼭대기에서 셈한다 */
function fountain(ctx: Ctx): { y: number } | null {
  const near = findBlocks(ctx, ['bedrock'], 64, (p) => p.x === 0 && p.z === 0, 400)
  if (!near.length) return null
  return { y: Math.max(...near.map((p) => p.y)) - 3 }
}

/** 서버가 셈하는 머리의 발밑. 앉으면 한 칸 숙인다 */
const headOf = (d: Entity) => d.position.offset(Math.sin(d.yaw) * NECK, SITTING.has(phaseOf(d)) ? -1 : 0, Math.cos(d.yaw) * NECK)

/** 드래곤 몸이 dir 쪽을 볼 때의 시선 각도. 드래곤은 몸의 앞뒤가 다른 몹과 반대다 */
const yawOf = (dir: Vec3) => Math.atan2(dir.x, dir.z)
const between = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))

/** 앉은 몸은 한가운데보다 이만큼 뒤로 물러나 있다 */
const SAT_BACK = 0.5
/**
 * dir 쪽을 보고 앉은 드래곤의 머리 밑에 침대 머리를 두고, 바깥쪽으로 침대 발치·벽·봇이 한 줄로 선다.
 * stand는 봇이 딛는 블록, y는 그 높이.
 */
export interface Post { stand: Vec3; dir: Vec3 }
export function postFor(dir: Vec3, y: number): Post {
  const head = new Vec3(0.5, y, 0.5).plus(dir.scaled(NECK - SAT_BACK)).floored()
  return { stand: head.plus(dir.scaled(3)), dir }
}
/** 봇이 서는 칸 */
const spotOf = ({ stand }: Post) => stand.offset(0, 1, 0)
/** 머리 상자(반 칸)에서 한 칸 안에 몸(0.3)이 들면 부딪힌 것으로 쳐 한 번에 9씩 다친다 */
const TOUCH = 2
/** 드래곤이 앞으로 나와 앉았으면 자리 안에서 그만큼 물러선다. 물러설 데가 모자라면 undefined */
function stance(post: Post, d: Entity): Vec3 | undefined {
  const short = headOf(d).dot(post.dir) + TOUCH - post.stand.offset(0.5, 0, 0.5).dot(post.dir)
  return short > 0.5 ? undefined : spotOf(post).plus(post.dir.scaled(Math.min(0.42, Math.max(0, short + 0.2))))
}
/** 몸통 상자는 한가운데에서 이만큼 뻗는다. 그 안의 칸에는 서버가 블록을 놓아 주지 않는다 */
const BODY = 8
/** 드래곤이 앞으로 나와 앉아 벽 자리까지 몸이 걸치면, 걸치지 않는 데까지 통째로 물린 자리 */
export function clearOf(post: Post, body: Vec3): Post {
  const column = post.stand.minus(post.dir), edge = body.dot(post.dir) + BODY
  const near = Math.min(column.dot(post.dir), column.plus(new Vec3(1, 0, 1)).dot(post.dir))
  return { stand: post.stand.plus(post.dir.scaled(Math.max(0, Math.min(3, Math.ceil(edge - near))))), dir: post.dir }
}
/** 벽 두 칸. 폭발을 이만큼이 막는다 */
const wallOf = ({ stand, dir }: Post) => [1, 2].map((up) => stand.minus(dir).offset(0, up, 0))
/** 기다리는 데서 자리까지 턱 없이 달려오는 길 */
const runway = ({ stand, dir }: Post) => [1, 2, 3].map((n) => stand.plus(dir.scaled(n)))
const waitAt = (dir: Vec3, y: number, side = 0) => new Vec3(0.5 + dir.x * (WAIT_RADIUS - 2) - dir.z * side, y, 0.5 + dir.z * (WAIT_RADIUS - 2) + dir.x * side)
const built = (bot: Bot, post: Post) => [post.stand, ...wallOf(post)].every((p) => isSolid(at(bot, p)))
const ready = (bot: Bot, post: Post) => feet(bot).equals(spotOf(post)) && built(bot, post)
const flat = (bot: Bot, p: Vec3) => Math.hypot(bot.entity.position.x - p.x, bot.entity.position.z - p.z)

/** 흑요석을 놓는다. 떨어졌으면 아무 블록이나 쓴다 */
async function strong(ctx: Ctx, p: Vec3) {
  const { bot } = ctx
  const b = at(bot, p)
  if (b && /obsidian|bedrock/.test(b.name)) return
  if (!find(bot, 'obsidian')) { if (!isSolid(b)) await placeFiller(ctx, p); return }
  if (isSolid(b)) await dig(ctx, p)
  await placeAt(ctx, p, 'obsidian')
}

/** 자리 하나를 짓는다. 발밑이 벽보다 먼저 날아가면 떨어지므로 발밑 앞쪽까지 메운다. */
async function raise(ctx: Ctx, post: Post, quick = false) {
  const { bot } = ctx
  const spot = spotOf(post)
  if (!feet(bot).equals(spot)) {
    const near = () => feet(bot).x === spot.x && feet(bot).z === spot.z
    if (!near() && !(await attempt(goTo(ctx, new goals.GoalXZ(spot.x, spot.z), 12_000)))) return
    if (feet(bot).y < spot.y) await pillar(ctx, spot.y, 'obsidian')
    while (near() && feet(bot).y > spot.y) { await dig(ctx, feet(bot).offset(0, -1, 0)); await ctx.sleep(250) }
    if (!feet(bot).equals(spot)) return
  }
  // 발밑이 약하면 첫 폭발에 꺼져 다음 침대를 놓지 못한다
  if (at(bot, post.stand)?.name !== 'obsidian' && count(bot, 'obsidian')) {
    await dig(ctx, post.stand)
    for (let t = 0; t < 20 && feet(bot).y >= spot.y; t++) await ctx.sleep(50)
    await pillar(ctx, spot.y, 'obsidian')
  }
  const front = post.stand.minus(post.dir)
  if (!isSolid(at(bot, front))) await placeFiller(ctx, front)
  for (const p of wallOf(post)) await strong(ctx, p)
  if (quick) return
  for (const p of runway(post)) if (!isSolid(at(bot, p))) await attempt(placeFiller(ctx, p))
  await ramp(ctx, post)
}

/** 섬 바닥은 쪽마다 높이가 다르다. 길 끝이 두 칸 턱이면 달려오다 막혀 머리 옆에 갇히므로 한 칸씩 내려가는 계단을 잇는다. */
async function ramp(ctx: Ctx, { stand, dir }: Post) {
  const { bot } = ctx
  const steps = [3, 2, 1].map((k) => stand.plus(dir.scaled(3 + k)).offset(0, -k, 0))
  const high = (p: Vec3) => isSolid(at(bot, p)) || isSolid(at(bot, p.offset(0, 1, 0)))
  if (steps.every(high)) return
  const from = stand.plus(dir.scaled(7))
  if (!(await attempt(goTo(ctx, new goals.GoalNearXZ(from.x, from.z, 0), 5000)))) return
  // 안쪽 단부터. 옆에 붙일 데가 있으면 깊은 구멍을 밑바닥부터 메우지 않고 걸쳐 놓는다
  const braced = (p: Vec3) => [...DIRS, new Vec3(0, -1, 0)].some((v) => isSolid(at(bot, p.plus(v))))
  for (const top of steps.reverse()) {
    if (high(top)) continue
    const spot = [top, top.offset(0, 1, 0)].find(braced)
    if (spot) { await attempt(placeFiller(ctx, spot)); continue }
    let low = 0
    while (low < 5 && !isSolid(at(bot, top.offset(0, -low - 1, 0)))) low++
    for (let up = -low; up <= 0; up++) if (!(await attempt(placeFiller(ctx, top.offset(0, up, 0))))) break
  }
}

/** 바깥 바닥에서 자리까지 한 칸 턱만으로 올라올 수 있는가 */
function paved(bot: Bot, post: Post): boolean {
  const high = (p: Vec3) => isSolid(at(bot, p)) || isSolid(at(bot, p.offset(0, 1, 0)))
  return runway(post).every((p) => isSolid(at(bot, p))) && [1, 2, 3].every((k) => high(post.stand.plus(post.dir.scaled(3 + k)).offset(0, -k, 0)))
}
/** 폭발에 날아간 길을 다시 잇는다. 자리만 남고 길이 없으면 드래곤이 코앞에 앉아도 들어가지 못한다 */
async function pave(ctx: Ctx, post: Post) {
  const { bot } = ctx
  ctx.log.event('pave', { pos: feet(bot) }, '자리로 가는 길을 다시 놓음')
  await ramp(ctx, post)
  for (const p of runway(post).reverse()) {
    if (isSolid(at(bot, p))) continue
    if (!inReach(ctx, p)) { const by = post.stand.plus(post.dir.scaled(4)); await attempt(goTo(ctx, new goals.GoalNearXZ(by.x, by.z, 1), 4000)) }
    if (!(await attempt(placeFiller(ctx, p)))) break
  }
  if (!paved(bot, post)) ctx.memory.ban('pave', 5000)
}

/** 고개를 이만큼 안으로 돌려 앉으면 침대가 제대로 먹힌다. 처음부터 STRAIGHT 안이면 미리 다가가도 홱 돌지 않는다 */
const ALIGNED = 0.9, STRAIGHT = 0.4
/** 이보다 크게 등지고 앉으면 끌고 온다. 한 번에 머리보다 LEAD만큼 앞선 데에 선다 */
const TURNED = 1.1, LEAD = 1.3, LURE_RADIUS = 10
/** 머리에 한 번 닿고(8) 불을 두 번 맞아도(6) 물러날 수 있는 체력 */
const HARDY = 15, SPENT = 9
/** 분수 둘레에는 되도록 기둥을 남기지 않게 달아나되, 이보다 다쳤으면 그 자리에서 올라선다 */
const RUN_HP = 14
/** 검으로 너덧 번이면 끝나는 체력 */
const SWORD_FINISH = 24
const MIN_BEDS = 1, UNSEEN_MS = 1800, LATE_MS = 1500
const EAST = new Vec3(1, 0, 0)
let rejoined = 0

async function fight(ctx: Ctx, y: number) {
  const { bot, log } = ctx
  // 날아오를 때는 언제나 동쪽 길목으로 고개를 돌린다. 동쪽 자리라야 첫 발 뒤에도 머리가 침대 앞에 남는다
  const home = postFor(EAST, y)
  let post = home
  // 날아다니는 드래곤이 뱉은 불덩이는 30초 동안 1초에 6씩 깎는 연기를 깐다. 연기가 없는 자리에서 기다린다
  const smoky = (p: Vec3) => smokeNear(bot, p)
  let lastPhase = -1, lastSwing = 0, traced = 0, traced2 = 0, dealt = 0, flames = 0, full = false, weave = 1
  let guarding = false
  const guard = (on: boolean) => { if (on === guarding) return; if (on) bot.activateItem(true); else bot.deactivateItem(); guarding = on }
  const swing = async (target: Entity, aim: Vec3) => {
    if (Date.now() - lastSwing < swingMs(bot)) return
    await equipWeapon(ctx)
    await bot.lookAt(aim, true)
    bot.attack(target)
    lastSwing = Date.now()
  }
  const near = async (to: Vec3, within = 1.5) => {
    if (flat(bot, to) <= within) return
    const here = bot.entity.position
    if (smoky(here) && !inSmoke(bot)) return // 연기 위에 올라서 있다. 걷힐 때까지 내려서지 않는다
    if (!smoky(here) && [0.25, 0.5, 0.75, 1].some((t) => smoky(here.plus(to.minus(here).scaled(t))))) return // 연기를 가로질러 가지 않는다
    if (!(await circle(ctx, to)) || flat(bot, to) > within) if (await runStraight(ctx, to, 1500, within * 0.7) < 1) await attempt(goTo(ctx, new goals.GoalNearXZ(to.x, to.z, 1), 3000))
  }

  // 걷거나 블록을 놓는 사이에 바뀐 상태도 제때 알아야 불을 뿜기 전에 터뜨린다
  let phaseAt = 0, seenPhase = -1, seenHp = 0
  const watch = (e: Entity) => {
    if (e.name !== 'ender_dragon') return
    const phase = phaseOf(e), hp = healthOf(e)
    if (phase !== seenPhase) {
      seenPhase = phase; phaseAt = Date.now()
      // 고개를 돌리기 시작할 때부터 정면이면 불을 뿜기까지 3초 남짓을 통째로 쓸 수 있다. 연기를 피하느라 바빠도 놓치지 않게 여기서 본다
      if (phase === SCAN) full = noticedBy === e.id && between(e.yaw, yawOf(post.dir)) < STRAIGHT
      else if (phase !== ROAR) full = false
    }
    if (SITTING.has(phase) && hp < seenHp) dealt += seenHp - hp
    seenHp = hp
  }
  bot.on('entityUpdate', watch)
  try {
  for (const end = Date.now() + 90_000; Date.now() < end;) {
    ctx.check(); ctx.progress()
    const d = dragonOf(ctx)
    if (ctx.memory.dragonDead) return
    if (!d) { await ctx.sleep(200); continue }
    const phase = phaseOf(d), hp = healthOf(d), sitting = SITTING.has(phase)
    // 침대를 터뜨릴 기회에는 화난 엔더맨을 모른 척한다. 그 밖에 코앞까지 오면 물을 부어 막게 놓아둔다(적 대응)
    const pest = !(phase === ROAR || (phase === SCAN && full)) && bot.nearestEntity((e) => enragedAtMe(e) && e.position.distanceTo(bot.entity.position) < 5)
    setLuring(pest ? 0 : 3000)
    if (process.env.DEBUG_BOT && (sitting || phase === LANDING) && Date.now() - traced > 500) { traced = Date.now(); console.debug(`  · ${phase} 방향 ${d.yaw.toFixed(2)} 몸 ${d.position} 봇 ${bot.entity.position} 자리 ${post.dir} ${ready(bot, post)}`) }
    if (phase !== lastPhase) {
      log.event('dragon', { phase, hp, yaw: d.yaw, pos: d.position }, `드래곤 상태 ${phase} 체력 ${Math.round(hp)} 방향 ${d.yaw.toFixed(2)} 깎은 양 ${dealt}`)
      lastPhase = phase
      if (!sitting) dealt = flames = 0
      if (phase === BREATH) flames++
      if (phase === ROAR) noticedBy = d.id
    }
    // 불을 뿜기 전까지 온전히 쓸 수 있는 기회에만 다가간다. 머리 가까이는 오래 있을수록 위험하다
    const last = flames >= 3
    const beds = count(bot, isBed)

    if ((sparing(bot, d) || !(built(bot, post) && (sitting || phase === LANDING))) && shootable(ctx)) return
    // 남은 수정이 있으면 침대로 깎아도 1분이면 도로 찬다. 침대를 아끼고 블록부터 모으러 간다
    const healing = sparing(bot, d)
    // 길을 이을 블록이 없으면 몇 번을 내려앉아도 들어가지 못한다
    const broke = fillerCount(bot) < 8 && !(built(bot, post) && paved(bot, home))
    if (((healing && fillerShort(ctx) > 0) || (broke && (sitting ? fillerCount(bot) < 3 && !built(bot, post) && phase === BREATH : phase !== LANDING))) && !ctx.memory.banned('scavenge') && !menaced(bot) && !smoky(bot.entity.position)) return
    post = sitting && !built(bot, home) ? clearOf(home, d.position) : home
    if (!sitting) {
      if (inSmoke(bot)) { guard(false); await escapeSmoke(ctx, bot.health > RUN_HP); await ctx.sleep(50); continue }
      if (smoky(bot.entity.position)) { guard(false); await sitOut(ctx); await ctx.sleep(50); continue }
      // 날아오를 때는 동쪽 길목 위를 훑고 간다. 벽 뒤 자리에 있으면 머리 위로 지나가고, 길목으로 나서면 받힌다
      if (phase === 4 && ready(bot, post) && Date.now() - phaseAt < 2500) { guard(hasShield(bot)); await bot.lookAt(d.position.offset(0, 1, 0), true); await ctx.sleep(50); continue }
      // 날아다니는 몸에 부딪히면 9씩 깎이고 밀려난다
      const charging = d.position.distanceTo(bot.entity.position) < 16 && hasShield(bot)
      guard(charging)
      if (charging) { await bot.lookAt(d.position.offset(0, 1, 0), true); await ctx.sleep(50); continue }
      if (phase === STRAFE) {
        // 불덩이는 쏘는 순간 봇이 있던 데로 날아온다. 멈춰 있지만 않으면 맞지 않는다
        guard(false)
        if (!ctx.memory.banned('pit') && pitTop(bot) !== undefined) return
        const to = waitAt(post.dir, y, weave * 16)
        if (isEnclosed(bot)) { await attempt(goTo(ctx, new goals.GoalNearXZ(to.x, to.z, 2), 5000)); continue } // 다쳐서 숨은 벽 안에 그대로 갇혀 있다
        if (flat(bot, to) < 3 || smoky(to) || await runStraight(ctx, to, 600, 2) < 1) weave = -weave
        await ctx.sleep(50)
        continue
      }
      // 내려앉기 시작했어도 아직 높으면 쌓을 틈이 있다. 발판 없이 앉으면 그 기회는 통째로 날아간다
      if ((phase !== LANDING || d.position.y - y > 10) && !built(bot, post) && !smoky(post.stand)) { await attempt(raise(ctx, post)); await ctx.sleep(50); continue }
      if ((phase !== LANDING || d.position.y - y > 10) && built(bot, post) && !paved(bot, home) && fillerCount(bot) && !ctx.memory.banned('pave') && !smoky(post.stand.plus(post.dir.scaled(5)))) { await attempt(pave(ctx, home)); await ctx.sleep(50); continue }
      if (!smoky(bot.entity.position) && (bot.food < 18 || (bot.food < 20 && bot.health < 16)) && pickFood(bot)) { await attempt(eat(ctx, 20)); continue }
      // 연기를 가로질러 피하면 더 다친다. 가까운 데부터, 가는 길도 맑은 데로 비킨다
      const here = bot.entity.position
      const spot = [0, 9, -9, 18, -18].map((s) => waitAt(post.dir, y, s)).find((p) => !smoky(p) && [0.25, 0.5, 0.75].every((t) => !smoky(here.plus(p.minus(here).scaled(t)))))
      if (spot) await near(spot)
      await bot.look(bot.entity.yaw, -1.2, true) // 엔더맨과 눈을 맞추지 않게 바닥을 본다
      await ctx.sleep(50)
      continue
    }

    // 자리 없이 앉았으면 불길이 걷힌 몇 초에라도 세운다. 드래곤은 네 번 불을 뿜도록 앉아 있으므로 다음 틈에 쓴다
    if (hp > SWORD_FINISH && beds && phase !== BREATH && bot.health >= HARDY && !built(bot, post) && fillerCount(bot) >= 3 && !smoky(post.stand) && !ctx.memory.banned('sitRaise')) {
      guard(false)
      if (!(await attempt(raise(ctx, post, true))) || !built(bot, post)) ctx.memory.ban('sitRaise', 1500)
      await ctx.sleep(50)
      continue
    }
    // 거의 잡았으면 침대 자리를 다시 짓느라 기다리지 않고 머리 앞으로 가서 검으로 끝낸다. 이때 놓치면 날아올라 몇 분을 더 쓴다
    if (hp <= SWORD_FINISH && phase !== BREATH && bot.health >= 12 && !ready(bot, post) && !inSmoke(bot)) {
      guard(false)
      setBracing(700)
      await equipWeapon(ctx)
      const head = headOf(d)
      const before = head.offset(Math.sin(d.yaw) * 2.4, 0, Math.cos(d.yaw) * 2.4)
      if (flat(bot, head) > 3.2) await runStraight(ctx, new Vec3(before.x, y, before.z), 700, 0.7)
      if (flat(bot, head) < 4) await swing({ ...d, id: d.id + 1, position: d.position } as Entity, head.offset(0, 0.5, 0))
      await ctx.sleep(50)
      continue
    }
    const off = between(d.yaw, yawOf(post.dir))
    // 비스듬히 앉았을 때 머리 가까이 서 있으면 봇을 좇아 홱 돌아 버린다. 고개를 다 돌리고 포효할 때 다가간다
    const settled = phase === ROAR || (phase === SCAN && full) || (phase === BREATH && Date.now() - phaseAt < LATE_MS && ready(bot, post))
    guard(false)
    if (phase === BREATH && inSmoke(bot) && !(ready(bot, post) && Date.now() - phaseAt < LATE_MS && bot.health >= 15)) { await escapeSmoke(ctx, bot.health > RUN_HP); await ctx.sleep(50); continue }
    // 무기를 바꿔 쥐면 힘이 다시 차야 하므로 미리 들고 기다린다
    await equipWeapon(ctx)
    // 포효하고서야 정면을 본 때도 몸이 성하면 달려든다. 불길이 퍼지기 전에 두세 개는 터뜨린다
    // 길목에 서 있지 않으면 돌아가는 사이 포효가 끝나 불길 한가운데에 닿는다
    const gate = bot.entity.position.minus(post.stand.offset(0.5, 0, 0.5))
    const lined = ready(bot, post) || (Math.abs(gate.x * post.dir.z) + Math.abs(gate.z * post.dir.x) < 1.5 && gate.dot(post.dir) > 0 && gate.dot(post.dir) < 8)
    // 나을 길이 없으면 기다려 봐야 더 약해질 뿐이다
    const mends = bot.food >= 18 || !!pickFood(bot)
    // 남은 침대로 끝낼 수 있으면 아무리 다쳤어도 덤빈다
    const finish = !mends && beds * 45 >= hp
    const hardy = finish ? 0 : mends ? HARDY : SPENT
    const dash = (phase === ROAR || (phase === BREATH && settled)) && lined && (bot.health >= 17 || finish) && beds >= (finish ? 1 : 2)
    if (process.env.DEBUG_BOT && settled && phaseAt !== traced2) { traced2 = phaseAt; console.debug(`  · 칠 틈 ${phase}: 체력 ${Math.round(bot.health)} 침대 ${beds} 자리 ${built(bot, post)} 블록 ${[post.stand, ...wallOf(post)].map((p) => at(bot, p)?.name)} 줄 ${lined} 서기 ${!!stance(post, d)} 비낌 ${off.toFixed(2)} 불 ${flames} 정면 ${full} 회복중 ${healing}`) }
    if (!settled || healing || (bot.health <= 8 && !finish) || (!ready(bot, post) && bot.health < hardy) || !built(bot, post) || !stance(post, d) || off > ALIGNED || (!full && !last && !dash && hp > SIT_LIMIT)) {
      // 길이 끊겼으면 드래곤이 앉아 있는 동안에라도 잇는다. 길목은 머리에서 여섯 칸 떨어져 있다
      if (phase !== ROAR && built(bot, post) && !paved(bot, home) && fillerCount(bot) && !ctx.memory.banned('pave') && ![3, 5].some((k) => smoky(post.stand.plus(post.dir.scaled(k))))) { await attempt(pave(ctx, home)); await ctx.sleep(50); continue }
      // 방패가 없으면 날아오르기 전에 길목 옆으로 비켜선다
      const aside = waitAt(post.dir, y, bot.entity.position.z < 0 ? -12 : 12)
      if (phase === BREATH && flames >= 4 && !hasShield(bot) && !smoky(aside)) { await near(aside); await bot.look(bot.entity.yaw, -1.2, true); await ctx.sleep(50); continue }
      // 네 번째 불이 끝나면 머리 위로 날아오르며 받는다. 방패를 들고 맞는다
      if (phase === BREATH && flames >= 4 && hasShield(bot) && !smoky(bot.entity.position)) { guard(true); await bot.lookAt(d.position.offset(0, 1, 0), true); await ctx.sleep(50); continue }
      // 드래곤은 머리와 가까운 봇일수록 빨리 돌아본다(거리 제곱에 반비례). 불을 뿜는 동안 머리 옆으로 가서 조금씩 동쪽으로 끌고 온다
      const rest = Math.atan2(Math.sin(yawOf(post.dir) - d.yaw), Math.cos(yawOf(post.dir) - d.yaw))
      const lure = d.yaw + Math.sign(rest) * Math.min(Math.abs(rest), LEAD)
      // 서버는 드래곤이 봇을 처음 볼 때의 시야 판정을 지우지 않고 계속 쓴다. 그때 가려져 있었으면 싸움 내내 보지 못하고
      // 앉았다가 그냥 날아간다. 다시 접속하면 새 개체가 되어 판정도 새로 하고, 남은 3초 안에 알아본다
      if (phase === SCAN && phaseAt && Date.now() - phaseAt > UNSEEN_MS && flat(bot, d.position) < 18 && Date.now() - rejoined > 15_000) {
        rejoined = Date.now()
        log.event('dragon', { unseen: true }, '드래곤이 봇을 알아보지 못해 다시 접속함')
        bot.quit('rejoin')
        await ctx.sleep(3000)
        return
      }
      const beside = new Vec3(0.5 + Math.sin(lure) * LURE_RADIUS, y, 0.5 + Math.cos(lure) * LURE_RADIUS)
      if (noticedBy === d.id && off > TURNED && !smoky(beside)) {
        if (Math.abs(rest) > LEAD || !built(bot, post)) await near(beside)
        else if (!feet(bot).equals(spotOf(post))) await attempt(stepNear(ctx, post, d))
      } else await near(waitAt(post.dir, y), 1)
      await bot.look(bot.entity.yaw, -1.2, true)
      await ctx.sleep(50)
      continue
    }
    // 몇 초뿐인 기회를 먹거나 숨느라 끊지 않는다
    if (bot.health > 8 || finish) setBracing(700)
    if (!ready(bot, post)) {
      if (!(await attempt(stepNear(ctx, post, d)))) { await ctx.sleep(50); continue }
      if (!built(bot, post)) await attempt(raise(ctx, post, true))
    }
    const spent = dealt + SWORD_DAMAGE > SIT_LIMIT
    // 포효가 끝난 직후에 닿았으면 불길이 자리까지 퍼지기 전에 터뜨린다. 조금 데더라도 기회를 통째로 버리는 것보다 낫다
    const late = phase === BREATH && Date.now() - phaseAt < LATE_MS && bot.health >= 15 && beds >= 2
    const now = spent || late || (phase === ROAR && Date.now() - phaseAt > ROAR_MS)
    if (now && beds >= MIN_BEDS && ready(bot, post)) { await burst(ctx, post); continue }
    // 머리가 아닌 데를 때리면 피해가 4분의 1이다. 서버는 머리에 드래곤 바로 다음 번호를 준다
    if (!spent || hp <= SIT_LIMIT) await swing({ ...d, id: d.id + 1, position: d.position } as Entity, post.stand.minus(post.dir.scaled(3)).offset(0.5, 2, 0.5))
    await ctx.sleep(50)
  }
  } finally { bot.off('entityUpdate', watch); guard(false) }
}

/** 앉아 있어도 머리와 목에 닿으면 크게 다친다. 분수 둘레를 돌아 to와 같은 쪽으로 간다. */
async function circle(ctx: Ctx, to: Vec3): Promise<boolean> {
  const { bot } = ctx
  const angle = (p: { x: number; z: number }) => Math.atan2(p.z - 0.5, p.x - 0.5)
  for (let n = 0; n < 8; n++) {
    const a = angle(bot.entity.position)
    const left = Math.atan2(Math.sin(angle(to) - a), Math.cos(angle(to) - a))
    if (Math.abs(left) < 0.6) return true
    const next = a + Math.sign(left) * Math.min(0.7, Math.abs(left))
    const way = new Vec3(0.5 + Math.cos(next) * (WAIT_RADIUS - 1), to.y, 0.5 + Math.sin(next) * (WAIT_RADIUS - 1))
    if (await runStraight(ctx, way, 2500, 2) < 2 && !(await attempt(goTo(ctx, new goals.GoalNearXZ(way.x, way.z, 2), 2500)))) return false
  }
  return false
}

/** 닦아 둔 길을 따라 자리까지 곧장 달려가 선다. 길이 한 칸 폭이라 비켜 가면 머리 옆으로 떨어진다. */
async function stepNear(ctx: Ctx, post: Post, d: Entity) {
  const { bot } = ctx
  const cell = stance(post, d) ?? spotOf(post), to = cell.offset(0.5, 0, 0.5)
  const aside = () => Math.abs((bot.entity.position.x - to.x) * post.dir.z) + Math.abs((bot.entity.position.z - to.z) * post.dir.x)
  if (flat(bot, to) > 1.2) {
    const mouth = to.plus(post.dir.scaled(3.5))
    if (aside() > 0.4 && await runStraight(ctx, mouth, 1500, 0.35) < 1 && aside() > 0.6) throw new SkillFailed('길 입구에 서지 못함')
    try {
      for (const end = Date.now() + 2000; Date.now() < end && flat(bot, to) > 0.7;) {
        ctx.check()
        const p = bot.entity.position
        await bot.look(Math.atan2(p.x - to.x, p.z - to.z), 0, true)
        bot.setControlState('forward', true)
        bot.setControlState('sprint', true)
        bot.setControlState('jump', cell.y > p.y + 0.6)
        await ctx.sleep(30)
      }
    } finally { bot.clearControlStates() }
  }
  await stepTo(ctx, cell, 0.1)
}

/** 침대를 놓고 터뜨리기를 되풀이한다. 첫 발에 드래곤이 날아오르기 시작하므로 쉬지 않고 이어야 한다. */
async function burst(ctx: Ctx, { stand, dir }: Post) {
  const { bot, log } = ctx
  let column = stand.minus(dir)
  const yaw = Math.atan2(dir.x, dir.z)
  for (const up of [1, 2]) for (const back of [1, 2]) { const p = column.minus(dir.scaled(back)).offset(0, up, 0); if (!isPassable(at(bot, p))) await attempt(dig(ctx, p)) }
  for (let t = 0; t < 12 && !bot.entity.onGround; t++) await ctx.sleep(50)
  const sat = dragonOf(ctx)
  await attempt(centerOn(ctx, (sat && stance({ stand, dir }, sat)) ?? stand.offset(0, 1, 0)))
  for (let n = 0, lastBlast = 0; n < 8; n++) {
    setBracing(1500) // 불이 옮겨붙어도 연달아 터뜨리는 몇 초는 버틴다
    const bed = find(bot, isBed)
    const d = dragonOf(ctx)
    if (!bed || !d || healthOf(d) <= 0) return
    const t0 = Date.now(), before = healthOf(d)
    // 흑요석이 아닌 벽은 한 발에 날아간다. 드래곤이 아직 앉아 있는 동안 도로 세우고 이어서 터뜨린다
    if (!isSolid(at(bot, column.offset(0, 1, 0)))) {
      const back = clearOf({ stand, dir }, d.position)
      if (!back.stand.equals(stand)) {
        stand = back.stand; column = stand.minus(dir)
        await attempt(stepTo(ctx, spotOf(back), 0.2))
      }
      for (const k of [0, 1, 2]) { const p = column.offset(0, k, 0); if (!isSolid(at(bot, p))) await attempt(placeFiller(ctx, p)) }
      log.event('bed', { wall: true, ms: Date.now() - t0 }, `날아간 벽을 다시 세움 (${Date.now() - t0}ms)`)
    }
    await equip(ctx, bed)
    await bot.look(yaw, -0.4, true)
    await ctx.sleep(Math.max(60, lastBlast + BED_GAP_MS - Date.now())) // 시선은 다음 틱에야 전송된다
    // 날아오르면 머리도 올라간다. 침대도 벽의 윗칸에 기대 놓는다
    const head = headOf(d), up = head.y > stand.y + 2.3 ? 2 : 1
    const support = at(bot, column.offset(0, up, 0)), foot = column.minus(dir).offset(0, up, 0)
    if (!isSolid(support)) throw new SkillFailed('벽이 없음')
    const miss = head.distanceTo(foot.minus(dir).offset(0.5, 0.5, 0.5))
    if (n && !SITTING.has(phaseOf(d)) && healthOf(d) > 25 && miss > WORTH) return
    // 놓고 나서 확인을 기다리면 그사이 드래곤 머리가 침대를 부순다. 놓기와 누르기를 한 틱에 보낸다
    const click = (bot as unknown as { _genericPlace(ref: { position: Vec3 }, face: Vec3, options: object): Promise<Vec3> })._genericPlace
    await click(support!, dir.scaled(-1), { forceLook: 'ignore', swingArm: 'right' })
    await click({ position: foot }, new Vec3(0, 1, 0), { forceLook: 'ignore', swingArm: 'right' })
    lastBlast = Date.now()
    if (process.env.DEBUG_BOT) for (let k = 0; k < 8; k++) { await ctx.sleep(50); const q = dragonOf(ctx); if (q) console.debug(`  · 침대 ${n + 1} +${Date.now() - lastBlast}ms 방향 ${q.yaw.toFixed(2)} 고개 ${q.pitch.toFixed(2)} 몸 ${q.position.toString()} 머리 ${headOf(q).toString()} 체력 ${healthOf(q)}`) }
    else await ctx.sleep(200)
    const now = dragonOf(ctx)
    log.event('bed', { before, after: now && healthOf(now), phase: now && phaseOf(now), ms: Date.now() - t0 }, `침대 ${n + 1}(머리와 ${miss.toFixed(1)}칸, 높이 ${up}): 드래곤 ${Math.round(before)} → ${now ? Math.round(healthOf(now)) : '사라짐'} 상태 ${now && phaseOf(now)} (봇 체력 ${Math.round(bot.health)}, ${Date.now() - t0}ms)`)
    if (now && !SITTING.has(phaseOf(now)) && headOf(now).distanceTo(foot) > WORTH) return
  }
}
