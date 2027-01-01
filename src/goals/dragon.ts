import type { Bot } from 'mineflayer'
import type { Entity } from 'prismarine-entity'
import { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { isBed } from '../core/items.ts'
import { dig, placeAt, placeFiller } from '../skills/blocks.ts'
import { setLuring, swingMs } from '../skills/combat.ts'
import { eat, pickFood } from '../skills/eat.ts'
import { findBlocks } from '../skills/gather.ts'
import { count, equip, equipWeapon, find } from '../skills/inventory.ts'
import { centerOn, goals, goTo, stepTo } from '../skills/move.ts'
import { tunnelTo } from '../skills/tunnel.ts'
import { runStraight } from '../skills/run.ts'
import { DIRS, at, dimensionOf, feet, isPassable, isSolid } from '../skills/world.ts'

/** 드래곤의 상태 번호(메타데이터 16번) */
const SITTING = new Set([5, 6, 7])
const LANDING = 3, BREATH = 5, ROAR = 7
const phaseOf = (e: Entity) => Number((e.metadata as unknown[])?.[16] ?? 0)
const healthOf = (e: Entity) => Number((e.metadata as unknown[])?.[9] ?? 200)
/** 머리는 몸 한가운데서 이만큼 앞에 있고, 앉으면 지면에서 한 칸 반쯤 위에 온다 */
const NECK = 6.5
/** 연기는 반지름 3에서 7까지 점점 퍼진다 */
const SMOKE_RADIUS = 8.5
/** 드래곤이 내려앉기를 기다리는 거리. 불을 뿜어도 연기가 닿지 않고, 드래곤이 봇을 찾는 20칸 안이다 */
const WAIT_RADIUS = 17
/** 폭발 하나가 준 피해 뒤 10틱 동안은 더 맞지 않는다 */
const BED_GAP_MS = 560
/** 날아가는 드래곤에게 이만큼도 못 주면 남은 침대는 다음 착지를 위해 아낀다 */
const WORTH = 15

/**
 * 봇을 알아본 드래곤. 서버는 드래곤이 봇을 볼 수 있는지 처음 한 번만 따지고 그 답을 끝까지 쓴다.
 * 첫 착지 때 벽에 가려 있으면 그 뒤로 영영 봇을 못 봐 돌아앉지도 않고 5초 만에 떠나므로, 그때만은 트인 데 서 있는다.
 */
let noticedBy = -1
const dragonOf = ({ bot }: Ctx) => Object.values(bot.entities).find((e) => e.name === 'ender_dragon' && e.isValid)

export async function dragon(ctx: Ctx) {
  const { bot } = ctx
  lowerGaze(bot)
  const rim = fountain(ctx)
  if (!rim) {
    // 흑요석 발판에서 시작한다. 섬 한가운데로 곧장 간다
    const p = bot.entity.position
    if (await attempt(goTo(ctx, new goals.GoalNearXZ(Math.max(0, p.x - 40), 0, 4), 30_000)) && bot.entity.position.x < p.x - 8) return
    return tunnelTo(ctx, new Vec3(Math.max(WAIT_RADIUS, Math.floor(p.x) - 24), Math.floor(p.y), 0), 2)
  }
  if (Math.hypot(bot.entity.position.x, bot.entity.position.z) > WAIT_RADIUS + 6) {
    if (await runStraight(ctx, new Vec3(WAIT_RADIUS, 0, 0)) > 6) return
    if (!(await attempt(goTo(ctx, new goals.GoalNearXZ(WAIT_RADIUS, 0, 3), 30_000)))) await tunnelTo(ctx, new Vec3(WAIT_RADIUS, rim.y + 2, 0), 2)
    return
  }
  await fight(ctx, rim.y + 2)
}

/** 걸을 때 앞을 보면 엔더맨과 눈이 마주친다. 걷는 방향은 좌우 각도로만 정해지므로 고개를 숙이고 걷는다 */
const lowered = new WeakSet<Bot>()
function lowerGaze(bot: Bot) {
  if (lowered.has(bot)) return
  lowered.add(bot)
  const look = bot.look.bind(bot)
  bot.look = (yaw, pitch, force) => look(yaw, pitch === 0 && dimensionOf(bot) === 'the_end' ? -0.8 : pitch, force)
}

/** 분수의 테두리 높이. 가운데 기둥(4칸) 꼭대기에서 셈한다 */
function fountain(ctx: Ctx): { y: number } | null {
  const near = findBlocks(ctx, ['bedrock'], 64, (p) => p.x === 0 && p.z === 0, 400)
  if (!near.length) return null
  return { y: Math.max(...near.map((p) => p.y)) - 3 }
}

export interface Post { stand: Vec3; dir: Vec3 }
/** 머리 바로 밑에 침대 머리를 두고, 바깥쪽으로 침대 발치·벽·봇이 한 줄로 서는 자리 */
export function postFor(body: Vec3, yaw: number, y: number): Post {
  const face = new Vec3(Math.sin(yaw), 0, Math.cos(yaw)) // 드래곤은 몸의 앞뒤가 다른 몹과 반대다
  const dir = DIRS.reduce((best, d) => (d.dot(face) > best.dot(face) ? d : best))
  const head = body.plus(face.scaled(NECK))
  return { stand: new Vec3(Math.floor(head.x), y, Math.floor(head.z)).plus(dir.scaled(3)), dir }
}
/** 그 기둥에서 y에 가장 가까운, 설 수 있는 높이 */
function groundAt(bot: Bot, p: Vec3): number {
  for (const dy of [0, 1, -1, 2, -2, 3, -3]) {
    const c = p.offset(0, dy, 0)
    if (isSolid(at(bot, c.offset(0, -1, 0))) && isPassable(at(bot, c)) && isPassable(at(bot, c.offset(0, 1, 0)))) return c.y
  }
  return p.y
}

async function strong(ctx: Ctx, p: Vec3) {
  const { bot } = ctx
  const b = at(bot, p)
  if (b && /obsidian|bedrock/.test(b.name)) return
  if (!find(bot, 'obsidian')) { if (!isSolid(b)) await placeFiller(ctx, p); return }
  if (isSolid(b)) await dig(ctx, p)
  await placeAt(ctx, p, 'obsidian')
}

/** 동쪽 축에 미리 지어 두는 자리. 기다리는 곳에 가만히 서 있으면 앉은 드래곤이 이쪽으로 돌아앉는다 */
const EAST = Math.PI / 2
/** 머리가 침대에서 세 칸쯤 비켜나는 각도. 여기까지는 폭발이 제대로 먹힌다 */
const ALIGNED = 0.9

async function fight(ctx: Ctx, y: number) {
  const { bot, log } = ctx
  const post = postFor(new Vec3(0.5, y, 0.5), EAST, y)
  post.stand.y = groundAt(bot, post.stand)
  // 날아다니는 드래곤이 뱉은 불덩이는 30초 동안 1초에 6씩 깎는 연기를 깐다. 연기가 없는 자리에서 기다린다
  const spots = [0, 9, -9, 18, -18].map((z) => new Vec3(WAIT_RADIUS + 0.5, y, z + 0.5))
  const smoky = (p: Vec3) => Object.values(bot.entities).some((e) => /^(area_effect_cloud|dragon_fireball)$/.test(e.name ?? '') && e.isValid && Math.hypot(e.position.x - p.x, e.position.z - p.z) < SMOKE_RADIUS)
  let lastPhase = -1, lastSwing = 0, traced = 0
  for (const end = Date.now() + 90_000; Date.now() < end;) {
    ctx.check(); ctx.progress()
    setLuring(3000) // 화난 엔더맨을 상대하러 나서면 드래곤에게 당한다
    const d = dragonOf(ctx)
    if (!d) { await ctx.sleep(200); continue }
    if (process.env.DEBUG_BOT && (SITTING.has(phaseOf(d)) || phaseOf(d) === LANDING) && Date.now() - traced > 200) { traced = Date.now(); console.debug(`  · ${phaseOf(d)} 방향 ${d.yaw.toFixed(2)} 몸 ${d.position} 봇 ${bot.entity.position} ${ready(bot, post)}`) }
    const wait = spots.find((p) => !smoky(p)) ?? spots[0]
    const phase = phaseOf(d), hp = healthOf(d), sitting = SITTING.has(phase)
    if (phase !== lastPhase) {
      log.event('dragon', { phase, hp, yaw: d.yaw, pos: d.position }, `드래곤 상태 ${phase} 체력 ${Math.round(hp)} 방향 ${d.yaw.toFixed(2)}`)
      lastPhase = phase
    }
    const built = () => isSolid(at(bot, post.stand)) && [1, 2].every((up) => isSolid(at(bot, post.stand.minus(post.dir).offset(0, up, 0))))
    if (!sitting && phase !== LANDING && !smoky(post.stand) && !built() && count(bot, isBed)) {
      if (!feet(bot).equals(post.stand)) await attempt(goTo(ctx, new goals.GoalBlock(post.stand.x, post.stand.y, post.stand.z), 8000))
      await attempt(raise(ctx, post))
      continue
    }
    const aligned = Math.abs(d.yaw - EAST) < ALIGNED
    const near = ready(bot, post)
    const up = post.stand.offset(0, 1, 0)
    // 드래곤은 봇이 있는 쪽을 보며 내려앉고, 곧 봇을 찾느라 고개를 돌린다. 앉는 순간 터뜨리려고 미리 자리에 선다
    if (phase === LANDING && !smoky(up) && noticedBy === d.id && built() && bot.health > 14) {
      if (!near) await attempt(stepNear(ctx, up))
      await bot.look(EAST, -1.2, true)
      await ctx.sleep(25)
      continue
    }
    if (phase === ROAR) noticedBy = d.id
    if (!sitting || phase === BREATH || !aligned || noticedBy !== d.id) {
      if (flat(bot, wait) > 2.5 && (await runStraight(ctx, wait, 2500)) < 1) await attempt(goTo(ctx, new goals.GoalNearXZ(wait.x, wait.z, 2), 4000))
      if (!sitting && !smoky(bot.entity.position) && (bot.food < 18 || (bot.food < 20 && bot.health < 16)) && pickFood(bot)) await attempt(eat(ctx, 20))
      await bot.look(EAST, -1.2, true) // 엔더맨과 눈을 맞추지 않게 바닥을 본다
      await ctx.sleep(50)
      continue
    }
    if (!near) {
      if (!(await attempt(stepNear(ctx, up)))) { await ctx.sleep(50); continue }
      if (!ready(bot, post)) await attempt(raise(ctx, post))
    }
    if (count(bot, isBed) && ready(bot, post)) { await burst(ctx, post); continue }
    if (Date.now() - lastSwing >= swingMs(bot)) {
      await equipWeapon(ctx)
      await bot.lookAt(post.stand.minus(post.dir.scaled(3)).offset(0.5, 2, 0.5), true)
      // 머리가 아닌 데를 때리면 피해가 4분의 1이다. 서버는 머리에 드래곤 바로 다음 번호를 준다
      bot.attack({ ...d, id: d.id + 1, position: d.position } as Entity)
      lastSwing = Date.now()
    }
    await ctx.sleep(50)
  }
}
const flat = (bot: Bot, p: Vec3) => Math.hypot(bot.entity.position.x - p.x, bot.entity.position.z - p.z)

/** 몇 칸 앞의 칸까지 곧장 달려가 선다 */
async function stepNear(ctx: Ctx, cell: Vec3) {
  const { bot } = ctx
  if (flat(bot, cell.offset(0.5, 0, 0.5)) > 1.8) await runStraight(ctx, cell.offset(1.5, 0, 0.5), 2500)
  await stepTo(ctx, cell, 0.25)
}

/** 흑요석 한 칸 위에 서서 벽을 앞에 둔 상태인가 */
const ready = (bot: Bot, { stand, dir }: Post) => feet(bot).equals(stand.offset(0, 1, 0)) && [1, 2].every((y) => isSolid(at(bot, stand.minus(dir).offset(0, y, 0))))

/** 발밑이 폭발에 날아가면 벽 밑으로 떨어져 죽으므로 흑요석을 딛고 올라서고, 그 높이에 두 칸 벽을 세운다. */
async function raise(ctx: Ctx, { stand, dir }: Post) {
  const { bot } = ctx
  const wall = stand.minus(dir)
  if (feet(bot).equals(stand)) {
    await centerOn(ctx, stand)
    bot.setControlState('jump', true)
    try {
      for (let t = 0; t < 20 && bot.entity.position.y < stand.y + 1.05; t++) await ctx.sleep(25)
      await strong(ctx, stand)
    } finally { bot.setControlState('jump', false) }
    for (let t = 0; t < 20 && !bot.entity.onGround; t++) await ctx.sleep(25)
  }
  for (const up of [0, 1, 2]) await strong(ctx, wall.offset(0, up, 0))
}

/** 침대를 놓고 터뜨리기를 되풀이한다. 첫 발에 드래곤이 날아오르기 시작하므로 쉬지 않고 이어야 한다. */
async function burst(ctx: Ctx, { stand, dir }: Post) {
  const { bot, log } = ctx
  const wall = stand.minus(dir), foot = wall.minus(dir), head = foot.minus(dir)
  const yaw = Math.atan2(dir.x, dir.z)
  for (const p of [foot, head]) if (!isPassable(at(bot, p))) await attempt(dig(ctx, p))
  await attempt(centerOn(ctx, stand.offset(0, 1, 0)))
  for (let n = 0, lastBlast = 0; n < 8; n++) {
    const bed = find(bot, isBed)
    const d = dragonOf(ctx)
    if (!bed || !d) return
    const t0 = Date.now(), before = healthOf(d)
    await equip(ctx, bed)
    const support = at(bot, wall)
    if (!isSolid(support)) throw new SkillFailed('벽이 없음')
    await bot.look(yaw, -0.4, true)
    await ctx.sleep(Math.max(60, lastBlast + BED_GAP_MS - Date.now())) // 시선은 다음 틱에야 전송된다
    // 놓고 나서 확인을 기다리면 그사이 드래곤 머리가 침대를 부순다. 놓기와 누르기를 한 틱에 보낸다
    const click = (bot as unknown as { _genericPlace(ref: { position: Vec3 }, face: Vec3, options: object): Promise<Vec3> })._genericPlace
    await click(support!, dir.scaled(-1), { forceLook: 'ignore', swingArm: 'right' })
    await click({ position: foot }, new Vec3(0, 1, 0), { forceLook: 'ignore', swingArm: 'right' })
    lastBlast = Date.now()
    await ctx.sleep(200)
    const now = dragonOf(ctx)
    log.event('bed', { before, after: now && healthOf(now), phase: now && phaseOf(now), ms: Date.now() - t0 }, `침대 ${n + 1}: 드래곤 ${Math.round(before)} → ${now ? Math.round(healthOf(now)) : '사라짐'} 상태 ${now && phaseOf(now)} (봇 체력 ${Math.round(bot.health)}, ${Date.now() - t0}ms)`)
    if (now && !SITTING.has(phaseOf(now)) && (n || before - healthOf(now) < WORTH)) return // 날아오른 뒤로는 한 발까지만 제대로 먹힌다
  }
}
