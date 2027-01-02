import type { Bot } from 'mineflayer'
import pathfinderPkg from 'mineflayer-pathfinder'
import type { Block } from 'prismarine-block'
import type { Entity } from 'prismarine-entity'
import { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { FILLER_BLOCKS } from '../core/items.ts'
import { DIRS, HARMFUL, at, dimensionOf, feet, isAir, isLava, isLiquid, isPassable, isSolid } from './world.ts'
import { dig } from './blocks.ts'

const { goals, Movements } = pathfinderPkg
export { goals }

const MAX_BUILD_DROP = 4

/**
 * 블록을 놓으며 from → to로 가도 되는가. 길찾기는 높이를 따지지 않아, 두면 양을 쫓아 허공에 50칸 탑을 쌓다 떨어져 죽는다.
 * 위로 쌓을 때는 네 방향 모두, 다리를 놓을 때는 건너갈 칸 아래가 떨어져도 되는 높이여야 한다. 좁은 구덩이에서는 벽이 있어 얼마든 쌓을 수 있다.
 */
export function safeToBuild(block: (p: Vec3) => Block | null, from: Vec3, to: Vec3): boolean {
  const shallow = (p: Vec3) => {
    for (let d = 0; d <= MAX_BUILD_DROP; d++) { const b = block(p.offset(0, -d, 0)); if (isLava(b)) return false; if (isSolid(b) || b?.name === 'water') return true }
    return false
  }
  return to.x === from.x && to.z === from.z ? DIRS.every((d) => shallow(from.plus(d))) : shallow(to.offset(0, -1, 0))
}

/** 용암 호숫가에서 일하는 중인 봇. 물살에 밀려 빠지지 않게 용암과 맞닿은 칸을 훨씬 엄하게 피한다. */
const lavaside = new WeakSet<Bot>()
export const setLavaside = (bot: Bot, on: boolean) => { if (on) lavaside.add(bot); else lavaside.delete(bot) }

const EDGE_COST = 6, ABYSS = 6
/** 발을 헛디디면 크게 떨어지는 칸인가 */
function abyss(bot: Bot, p: Vec3): boolean {
  for (let d = 0; d <= ABYSS; d++) {
    const b = at(bot, p.offset(0, -d, 0))
    if (!b || isLava(b)) return true
    if (isSolid(b)) return false
  }
  return true
}

/** 밑에 석순이 솟은 낭떠러지인가 */
function spiked(bot: Bot, p: Vec3): boolean {
  for (let d = 1; d <= 16; d++) {
    const b = at(bot, p.offset(0, -d, 0))
    if (b?.name === 'pointed_dripstone') return d > 1
    if (!b || isSolid(b) || isLiquid(b)) return false
  }
  return false
}

export function createMovements(bot: Bot) {
  const ids = (names: Iterable<string>) => [...names].map((n) => bot.registry.blocksByName[n]?.id).filter((id) => id !== undefined)
  const make = (lavasideCost: number) => {
    const m = new Movements(bot)
    m.maxDropDown = 3 // 낙하 피해 없는 높이까지만
    m.allowParkour = false
    m.infiniteLiquidDropdownDistance = false
    m.liquidCost = 4
    for (const id of ids([...HARMFUL, 'nether_portal'])) m.blocksToAvoid.add(id) // 포탈을 스치면 다른 차원으로 넘어간다
    for (const id of ids(['spawner', 'nether_gold_ore', 'gilded_blackstone', 'gold_block'])) m.blocksCantBreak.add(id)
    for (const id of ids(['red_sand', 'suspicious_sand', 'suspicious_gravel'])) m.gravityBlocks.add(id)
    m.entitiesToAvoid.add('creeper')
    // 용암 호숫가 끝을 밟고 가다 밀리거나 미끄러지면 죽으므로 한 칸 떨어져 다닌다
    m.exclusionAreasStep.push((b) => {
      const care = lavaside.has(bot)
      if (!b.position || (!care && dimensionOf(bot) === 'overworld' && b.position.y > 40)) return 0
      return DIRS.some((d) => isLava(at(bot, b.position.plus(d))) || isLava(at(bot, b.position.plus(d).offset(0, -1, 0)))) ? (care ? lavasideCost : 8) : 0
    })
    // 네더의 벼랑 밑은 대개 용암 바다다. 한 번 헛디디면 끝이므로 둘러 갈 수 있으면 가장자리를 밟지 않는다
    m.exclusionAreasStep.push((b) => b.position && dimensionOf(bot) === 'the_nether' && DIRS.some((d) => abyss(bot, b.position.plus(d))) ? EDGE_COST : 0)
    m.exclusionAreasStep.push((b) => b.position && DIRS.some((d) => isPassable(at(bot, b.position.plus(d))) && spiked(bot, b.position.plus(d))) ? EDGE_COST * 2 : 0)
    const landing = (m as unknown as { getLandingBlock: (n: Vec3, d: Vec3) => { position: Vec3 } | null }).getLandingBlock.bind(m)
    ;(m as unknown as { getLandingBlock: typeof landing }).getLandingBlock = (n, d) => { const to = landing(n, d); return to && at(bot, to.position.offset(0, -1, 0))?.name === 'pointed_dripstone' ? null : to }
    // pathfinder는 onGround일 때만 블록을 캐서, 물속에서 캐는 경로를 받으면 멈춘 채 가라앉는다
    const neighbors = m.getNeighbors.bind(m)
    m.getNeighbors = (node) => {
      const from = new Vec3(node.x, node.y, node.z)
      const moves = neighbors(node).filter((n) => !n.toPlace.length || safeToBuild((p) => at(bot, p), from, new Vec3(n.x, n.y, n.z)))
      return isLiquid(at(bot, from)) ? moves.filter((n) => !n.toBreak.length && !n.toPlace.length) : moves
    }
    return m
  }
  const travel = make(30)
  // 발판 놓기·땅파기 이동이 도구 재료용 조약돌보다 잡석을 먼저 쓰게 한다
  travel.scafoldingBlocks = FILLER_BLOCKS.map((n) => bot.registry.itemsByName[n]?.id).filter((id) => id !== undefined)
  const combat = make(40) // 블록을 놓을 수 없어 우회로가 없을 수 있다. 아예 막으면(100 초과) 눈앞의 흑요석도 못 줍는다
  combat.canDig = false
  combat.scafoldingBlocks = []
  combat.allow1by1towers = false
  // 집을 드나들 때는 나무 문을 빈칸으로 치고, 다가서면 openDoors가 연다
  const town = make(30)
  town.scafoldingBlocks = travel.scafoldingBlocks
  const plain = town.getBlock.bind(town)
  town.getBlock = (pos, dx, dy, dz) => {
    const b = plain(pos, dx, dy, dz)
    if (!WOOD_DOOR.test(b.name ?? '')) return b
    return Object.assign(b, { safe: true, physical: false, height: pos.y + dy })
  }
  // 문 칸은 정면으로만 드나든다. 비스듬히 가면 문틀에 걸린다
  const doorway = (p: Vec3) => { const b = at(bot, p); return b && WOOD_DOOR.test(b.name) ? String(b.getProperties().facing) : undefined }
  const around = town.getNeighbors.bind(town)
  town.getNeighbors = (node) => around(node).filter((n) => {
    const facing = doorway(new Vec3(node.x, node.y, node.z)) ?? doorway(new Vec3(n.x, n.y, n.z))
    return !facing || (/east|west/.test(facing) ? n.z === node.z : n.x === node.x)
  })
  return { travel, combat, town }
}

/**
 * pathfinder는 경로를 소진했는데 목표 칸 판정이 어긋나면 재계산 없이 영원히 멈춘다.
 * 같은 목표 객체를 다시 설정하면 진행 중인 goto를 깨지 않고 새로 계산시킬 수 있다.
 */
export function attachPathWatchdog(bot: Bot): () => void {
  let thinkingUntil = 0 // 계산 중이면 매 틱 partial이 오므로, 소식이 끊기면 계산도 끊긴 것이다
  let idleSince = 0
  let retries = 0
  bot.on('path_update', (r) => { thinkingUntil = r.status === 'partial' ? Date.now() + 1500 : 0 })
  bot.on('goal_reached', () => { retries = 0 })
  let spot: Vec3 | null = null
  let spotSince = 0
  let side: 'left' | 'right' = 'left'
  // 물살에 밀려 블록 모서리에 걸리면 길찾기는 계속 앞으로만 걷는다. 이동 중인데 제자리면 옆걸음을 번갈아 섞는다
  const unsnag = () => {
    const pf = bot.pathfinder
    const pos = bot.entity?.position
    if (!pos || !pf.goal || !pf.isMoving() || pf.isMining() || pf.isBuilding() || !spot || Math.hypot(spot.x - pos.x, spot.z - pos.z) > 0.6 || Math.abs(spot.y - pos.y) > 1) {
      spot = pos?.clone() ?? null
      spotSince = Date.now()
      return
    }
    if (Date.now() - spotSince < 2000) return
    spotSince = Date.now()
    // 지금 칸의 가운데 쪽으로 붙으면 모서리에서 떨어진다. 이미 가운데면 번갈아 해 본다
    const mid = pos.floored().offset(0.5, 0, 0.5).minus(pos)
    const right = mid.x * Math.cos(bot.entity.yaw) - mid.z * Math.sin(bot.entity.yaw)
    side = Math.abs(right) > 0.15 ? (right > 0 ? 'right' : 'left') : side === 'left' ? 'right' : 'left'
    const strafe = side
    const sign = strafe === 'right' ? 1 : -1
    if (cliffAhead((p) => at(bot, p), pos, pos.offset(Math.cos(bot.entity.yaw) * sign, 0, -Math.sin(bot.entity.yaw) * sign))) return
    bot.setControlState(strafe, true)
    setTimeout(() => bot.setControlState(strafe, false), 700)
  }
  const timer = setInterval(() => {
    unsnag()
    const pf = bot.pathfinder
    const goal = pf.goal
    const busy = !goal || Date.now() < thinkingUntil || pf.isMoving() || pf.isMining() || pf.isBuilding() || !bot.entity
    if (busy || goal.isEnd(bot.entity.position.floored() as never)) { idleSince = 0; return }
    idleSince ||= Date.now()
    if (Date.now() - idleSince < 1000) return
    idleSince = 0
    if (++retries > 3) { retries = 0; pf.setGoal(null) } else pf.setGoal(goal)
  }, 250)
  return () => clearInterval(timer)
}

const WOOD_DOOR = /^(?!iron_).*_door$/
/**
 * 마을 안을 다닌다. 길찾기는 닫힌 문을 벽으로 알고 그 앞에 멈춰 서거나 손으로 부순다.
 * 그래서 길만 셈하게 하고, 문 앞뒤 몇 칸은 문을 열며 한 칸씩 직접 걷는다. 주민이 문을 도로 닫으므로 디딜 때마다 본다.
 */
export async function goInTown(ctx: Ctx, p: Vec3, range: number, timeoutMs: number) {
  const { bot } = ctx
  const goal = new goals.GoalNear(p.x, p.y, p.z, range), end = Date.now() + timeoutMs
  const isDoor = (q: Vec3) => WOOD_DOOR.test(at(bot, q)?.name ?? '')
  for (let t = 0; t < 12 && Date.now() < end; t++) {
    ctx.check(); ctx.progress()
    if (goal.isEnd(feet(bot) as never)) return
    bot.pathfinder.setGoal(null)
    const { path, status } = bot.pathfinder.getPathTo(ctx.moves.town, goal as never, 1500)
    const cells = path.map((n) => new Vec3(Math.floor(n.x), Math.round(n.y), Math.floor(n.z)))
    cells.forEach((c, i) => { if (isDoor(c.offset(0, -1, 0))) cells[i] = c.offset(0, -1, 0) }) // 문 칸은 문 꼭대기 높이로 나온다
    const door = isDoor(feet(bot)) ? 0 : cells.findIndex(isDoor)
    const left = () => Math.max(500, end - Date.now())
    // 멀면 길이 도중까지만 나온다. 집 앞 문은 거기 가서야 보인다
    const last = cells.at(-1)
    if (door < 0 && status !== 'success' && last) { await attempt(goTo(ctx, new goals.GoalNear(last.x, last.y, last.z, 2), Math.min(left(), 2500 + cells.length * 250), 'town')); continue }
    if (process.env.DEBUG_BOT) console.debug(`  · 마을길 ${t} ${feet(bot)} → ${p} ${status} 문 ${door}/${cells.length} 캐는 칸 ${path.findIndex((n) => n.toBreak.length || n.toPlace.length)} 둘레 ${DIRS.map((d) => [0, 1].map((y) => at(bot, p.plus(d).offset(0, y, 0))?.name).join('/')).join(' ')}`)
    if (door < 0) { if (await attempt(goTo(ctx, goal, left(), 'town'))) return; continue }
    if (door > 10) { const c = cells[door - 6]; if (!(await attempt(goTo(ctx, new goals.GoalNear(c.x, c.y, c.z, 2), Math.min(left(), 2500 + door * 250), 'town')))) await ctx.sleep(200); continue }
    await attempt((async () => {
      for (const [i, c] of cells.slice(0, door + 2).entries()) {
        if (path[i].toBreak.length || path[i].toPlace.length) throw new SkillFailed('캐야 하는 길')
        for (const q of [c, feet(bot)]) for (let n = 0; n < 4; n++) {
          const b = at(bot, q)
          if (!b || !isDoor(q) || String(b.getProperties().open) === 'true') break
          await attempt(ctx.guard(bot.activateBlock(b), 1000, '문 열기'))
          await ctx.sleep(150)
        }
        await stepTo(ctx, c)
      }
    })())
  }
  if (!goal.isEnd(feet(bot) as never)) throw new SkillFailed('마을 집에 들어가지 못함')
}

export async function goTo(ctx: Ctx, goal: InstanceType<typeof goals.Goal>, timeoutMs = 45_000, mode: 'travel' | 'combat' | 'town' = 'travel') {
  ctx.check()
  ctx.bot.pathfinder.setMovements(ctx.moves[mode])
  ctx.bot.pathfinder.thinkTimeout = 4000
  try { await ctx.guard(ctx.bot.pathfinder.goto(goal), timeoutMs, '이동') } catch (err) {
    // 길이 없다고 해도 길찾기는 목표를 쥐고 계속 다시 셈하며, 그 뒤에 손수 캐는 것을 번번이 끊는다
    ctx.bot.pathfinder.setGoal(null)
    throw err
  }
  // 빈 경로를 받으면 goto가 도착하지 않고도 성공을 돌려준다
  const p = feet(ctx.bot)
  if (![p, p.offset(0, 1, 0), p.offset(0, -1, 0)].some((q) => goal.isEnd(q as never))) throw new SkillFailed('이동: 도착하지 못함')
}
export const goNear = (ctx: Ctx, p: Vec3, range: number, timeoutMs?: number) =>
  goTo(ctx, new goals.GoalNear(p.x, p.y, p.z, range), timeoutMs)

export const distance = (bot: Bot, p: Vec3) => bot.entity.position.distanceTo(p)

/** to 쪽으로 곧장 걸으면 곧 디딜 곳 없는 낭떠러지(4칸 이상)인가. 길찾기를 거치지 않는 걸음에서 쓴다. */
export function cliffAhead(block: (p: Vec3) => Block | null, from: Vec3, to: Vec3): boolean {
  const way = to.minus(from)
  way.y = 0
  const len = way.norm()
  if (len < 0.05) return false
  const p = from.plus(way.scaled(Math.min(1, 0.7 / len)))
  for (let d = 0; d <= MAX_BUILD_DROP; d++) {
    const b = block(new Vec3(p.x, p.y + 0.01 - d, p.z).floored())
    if (!b || isSolid(b) || isLiquid(b)) return false
  }
  return true
}

/**
 * 무엇을 하던 중이든 4칸 넘는 낭떠러지로 걸어 나가려 하면 웅크린다. 웅크리면 가장자리에서 멈춘다.
 * 길찾기는 3칸 넘게 뛰어내리지 않으므로 정상 이동에는 걸리지 않는다.
 */
/** 일부러 뛰어내리는 동안에는 가장자리 보호를 쉰다 */
let leaping = false
export const setLeaping = (on: boolean) => { leaping = on }
export function attachEdgeGuard(bot: Bot): () => void {
  let held = false
  const tick = () => {
    const e = bot.entity
    if (!e) return
    const key = (name: 'forward' | 'back' | 'left' | 'right') => (bot.getControlState(name) ? 1 : 0)
    const ahead = key('forward') - key('back'), side = key('right') - key('left')
    const sin = Math.sin(e.yaw), cos = Math.cos(e.yaw)
    // 가장자리에 멈춰 선 순간 웅크리기를 풀면 다시 밀려 나가므로, 속도와 함께 누르고 있는 방향도 본다
    const ways = [new Vec3(e.velocity.x, 0, e.velocity.z), new Vec3(side * cos - ahead * sin, 0, -side * sin - ahead * cos)]
    const risky = !leaping && e.onGround && ways.some((v) => v.norm() > 0.02 && cliffAhead((p) => at(bot, p), e.position, e.position.plus(v.scaled(1 / v.norm()))))
    if (risky) { held = true; bot.setControlState('sneak', true) }
    else if (held && e.onGround) { held = false; bot.setControlState('sneak', false) }
  }
  bot.on('physicsTick', tick)
  return () => { bot.removeListener('physicsTick', tick) }
}

/** 인접 칸으로 직접 걸어간다(1칸 오르내림 포함). 좁은 굴에서는 pathfinder보다 빠르고 예측 가능하다. tolerance는 칸 중앙과의 허용 오차. */
export async function stepTo(ctx: Ctx, cell: Vec3, tolerance = 0.3) {
  const { bot } = ctx
  const target = cell.offset(0.5, 0, 0.5)
  const deadline = Date.now() + 3000
  try {
    while (true) {
      ctx.check()
      const p = bot.entity.position
      const flat = Math.hypot(target.x - p.x, target.z - p.z)
      if (flat < tolerance && Math.abs(p.y - cell.y) < 0.6 && (bot.entity.onGround || bot.entity.isInWater)) return
      if (Date.now() > deadline) throw new SkillFailed('한 칸 이동 실패')
      await bot.look(Math.atan2(p.x - target.x, p.z - target.z), 0, true)
      bot.setControlState('forward', flat >= Math.min(0.2, tolerance))
      bot.setControlState('jump', cell.y > p.y + 0.6 && flat < 1.4)
      await ctx.sleep(30)
    }
  } finally { bot.clearControlStates() }
}

/** 몸이 옆 칸에 걸치지 않게 칸 중앙에 선다. 걸쳐 있으면 옆 칸 블록 설치가 거부된다. */
export const centerOn = (ctx: Ctx, cell: Vec3) => stepTo(ctx, cell, 0.15)

/** 멈춰도 되는 칸인가: 몸이 들어가고, 발밑이 단단하고, 옆에 용암이 없다. */
export function standable(bot: Bot, p: Vec3): boolean {
  const floor = at(bot, p.offset(0, -1, 0))
  return isPassable(at(bot, p)) && isPassable(at(bot, p.offset(0, 1, 0))) && isSolid(floor) && !HARMFUL.has(floor!.name) &&
    !DIRS.some((d) => isLava(at(bot, p.plus(d))))
}

export function nearestStandable(bot: Bot, radius: number, accept: (p: Vec3) => boolean = () => true): Vec3 | null {
  const origin = feet(bot)
  let best: Vec3 | null = null
  let bestDist = Infinity
  for (let y = -3; y <= 4; y++) for (let x = -radius; x <= radius; x++) for (let z = -radius; z <= radius; z++) {
    const d = x * x + z * z + y * y * 2
    if (d >= bestDist) continue
    const p = origin.offset(x, y, z)
    if (standable(bot, p) && accept(p)) { best = p; bestDist = d }
  }
  return best
}

/** 포탈 칸과 그 곁에서는 숨을 곳도 못 만들고, 스치면 도로 넘어간다. 몇 칸 떨어진 데로 나온다 */
export async function leavePortal(ctx: Ctx) {
  const { bot } = ctx
  const near = (p: Vec3, r: number) => { for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) for (const y of [0, 1]) if (at(bot, p.offset(x, y, z))?.name === 'nether_portal') return true; return false }
  if (!near(feet(bot), 1)) return
  const to = nearestStandable(bot, 8, (p) => !near(p, 2))
  if (to) await attempt(goTo(ctx, new goals.GoalBlock(to.x, to.y, to.z), 10_000))
}

/** target 쪽으로 한 걸음 직진하면 용암에 빠지는가 */
export function lavaAhead(bot: Bot, target: Vec3): boolean {
  const ahead = target.minus(bot.entity.position)
  ahead.y = 0
  const next = bot.entity.position.plus(ahead.scaled(1 / Math.max(1, ahead.norm()))).floored()
  return [0, -1, -2].some((y) => isLava(at(bot, next.offset(0, y, 0))))
}

/**
 * 옆 칸 cell로 가려면 지금 바라볼 지점. 물살에 밀려 칸 가장자리에 있을 때 곧장 향하면 모퉁이 블록에 걸리므로,
 * 진행 방향과 직각인 축이 칸 가운데에 맞을 때까지는 가운데로 먼저 붙는다.
 */
export function cornerSafeAim(pos: Vec3, cell: Vec3): Vec3 {
  const here = pos.floored()
  const d = cell.minus(here)
  const goal = new Vec3(cell.x + 0.5, pos.y + 1.62, cell.z + 0.5)
  if (Math.abs(d.x) + Math.abs(d.z) !== 1) return goal
  if (d.x !== 0) return Math.abs(here.z + 0.5 - pos.z) > 0.19 ? new Vec3(pos.x, goal.y, here.z + 0.5) : goal
  return Math.abs(here.x + 0.5 - pos.x) > 0.19 ? new Vec3(here.x + 0.5, goal.y, pos.z) : goal
}

/** 물에 잠긴 구덩이에서는 길찾기가 잘 안 풀리므로 뭍을 보고 점프하며 직진한다. */
export async function swimTo(ctx: Ctx, shore: Vec3, maxMs = 4000): Promise<boolean> {
  const { bot } = ctx
  const end = Date.now() + maxMs
  const there = () => bot.entity.onGround && !isLiquid(at(bot, feet(bot))) && bot.entity.position.distanceTo(shore.offset(0.5, 0, 0.5)) < 1.5
  try {
    while (Date.now() < end && !there()) {
      if (lavaAhead(bot, shore.offset(0.5, 0, 0.5))) return false
      await bot.lookAt(shore.offset(0.5, 1.6, 0.5), true)
      bot.setControlState('jump', true)
      bot.setControlState('forward', true)
      await ctx.sleep(50)
    }
  } finally { bot.clearControlStates() }
  return there()
}

/** 엔티티에서 멀어진다. */
export async function fleeFrom(ctx: Ctx, entity: Entity, range = 16, timeoutMs = 6000): Promise<boolean> {
  return attempt(goTo(ctx, new goals.GoalInvert(new goals.GoalFollow(entity, range)), timeoutMs, 'combat'))
}

/** 새 청크를 보러 약 32칸 이동한다. 물을 피해 진행 방향을 고르고, 막히면 방향을 튼다. */
export async function explore(ctx: Ctx, legs = 1, toWater = false) {
  const { memory, bot } = ctx
  for (let done = 0, tries = 0; done < legs && tries < legs + 5; tries++) {
    await ctx.sleep(50)
    const dist = 28 + Math.random() * 12
    memory.exploreHeading = bestHeading(ctx, dist, toWater)
    const x = bot.entity.position.x + Math.cos(memory.exploreHeading) * dist
    const z = bot.entity.position.z + Math.sin(memory.exploreHeading) * dist
    const start = bot.entity.position.clone()
    memory.explored = [...memory.explored.slice(-99), start]
    // 물에 떠 있으면 길찾기를 기다리는 사이 드라운드가 모여든다. 곧장 헤엄쳐 간다
    const afloat = isWet(at(bot, feet(bot))) && !isSolid(at(bot, feet(bot).offset(0, -1, 0)))
    if (!afloat || !(await attempt(crossWater(ctx, memory.exploreHeading)))) await attempt(goTo(ctx, new goals.GoalNearXZ(x, z, 5), 40_000))
    if (start.distanceTo(bot.entity.position) > dist * 0.5) { done++; memory.exploreHeading += Math.random() * 0.5 - 0.25 }
    else if (underSea(bot) && await attempt(crossWater(ctx, memory.exploreHeading))) { if (start.distanceTo(bot.entity.position) > dist * 0.5) done++ }
    else memory.exploreHeading += Math.PI / 2 + Math.random() * 0.8
  }
}

/** 몹도 양도 생기지 않는 버섯 섬의 땅인가 */
const barren = (b: Block | null) => b?.name === 'mycelium'
const surfaceAt = (bot: Bot, x: number, z: number) => {
  for (let y = Math.floor(bot.entity.position.y) + 40; y > 40; y--) { const b = at(bot, new Vec3(x, y, z)); if (b && !isAir(b) && !/mushroom|_leaves$|_log$|stem$/.test(b.name)) return b }
  return null
}

/**
 * 버섯 섬에서는 거미도 스켈레톤도 양도 나오지 않는데, 평소 탐색은 물을 꺼려 섬만 맴돈다. 한 방향을 정해 다른 뭍에 닿을 때까지 건넌다.
 * 버섯 섬이 아니면 아무것도 하지 않고 false.
 */
export async function leaveIsle(ctx: Ctx): Promise<boolean> {
  const { bot, memory, log } = ctx
  const here = () => surfaceAt(bot, Math.floor(bot.entity.position.x), Math.floor(bot.entity.position.z))
  if (!barren(here())) return false
  const pos = bot.entity.position
  /** 다른 뭍이 보이면 거기까지의 거리, 안 보이면 섬을 벗어나는 거리에 벌점 */
  const cost = (h: number) => {
    let isle = 0
    for (let d = 8; d <= 160; d += 8) {
      const b = surfaceAt(bot, Math.floor(pos.x + Math.cos(h) * d), Math.floor(pos.z + Math.sin(h) * d))
      if (!b) break
      if (barren(b)) isle = d
      else if (isSolid(b) && d - isle > 8) return d
    }
    return 200 + isle
  }
  const heading = Array.from({ length: 16 }, (_, k) => (k * Math.PI) / 8).sort((a, b) => cost(a) - cost(b))[0]
  log.event('isle', { pos: feet(bot), heading }, '버섯 섬에는 몹이 없어 다른 뭍으로 건너감')
  for (let leg = 0, idle = 0; leg < 24 && idle < 3; leg++) {
    await ctx.sleep(50)
    const from = bot.entity.position.clone()
    const afloat = isWet(at(bot, feet(bot)))
    if (!afloat && !barren(here()) && isSolid(here())) break
    if (afloat) await attempt(crossWater(ctx, heading))
    else await attempt(goTo(ctx, new goals.GoalNearXZ(from.x + Math.cos(heading) * 24, from.z + Math.sin(heading) * 24, 4), 20_000))
    idle = from.distanceTo(bot.entity.position) < 4 ? idle + 1 : 0
  }
  memory.exploreHeading = heading
  return true
}

/** 해초와 켈프도 물에 잠겨 있다 */
const isWet = (b: Block | null) => isLiquid(b) || /^(kelp|kelp_plant|seagrass|tall_seagrass|bubble_column)$/.test(b?.name ?? '')
/** 머리 위가 바다인가. 바다 밑에서 파고 올라오면 물과 바닥 사이에 갇혀 길찾기로는 나가지 못한다 */
const underSea = (bot: Bot) => {
  const head = feet(bot)
  const columns = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]
  return [0, 1, 2, 3, 4, 5, 6, 7, 8].some((y) => columns.filter(([x, z]) => isWet(at(bot, head.offset(x, y, z)))).length >= 3)
}

const CROSS_MS = 45_000
/** 수면으로 떠올라 한 방향으로 헤엄친다. 충분히 간 뒤 뭍에 닿거나 시간이 다 되면 멈춘다 */
export async function crossWater(ctx: Ctx, heading: number, far = Infinity) {
  const { bot } = ctx
  const from = bot.entity.position.clone()
  const gone = () => Math.hypot(bot.entity.position.x - from.x, bot.entity.position.z - from.z)
  let last = from.clone(), stuckAt = Date.now()
  ctx.log.event('swim', { pos: from }, '바다 밑에서 떠올라 헤엄쳐 건넘')
  try {
    for (const end = Date.now() + CROSS_MS; Date.now() < end;) {
      ctx.progress()
      if (gone() > far) return
      const f = feet(bot), above = f.offset(0, 2, 0)
      const sunk = isWet(at(bot, f.offset(0, 1, 0))) || !isWet(at(bot, f))
      if (gone() > 12 && bot.entity.onGround && !isWet(at(bot, f))) return
      if (gone() < 3 && sunk && isSolid(at(bot, above))) { bot.clearControlStates(); if (!(await attempt(dig(ctx, above)))) return }
      if (last.distanceTo(bot.entity.position) > 1) { last = bot.entity.position.clone(); stuckAt = Date.now() }
      else if (Date.now() - stuckAt > 4000) return
      await bot.look(Math.atan2(-Math.cos(heading), -Math.sin(heading)), 0, true)
      bot.setControlState('jump', true)
      bot.setControlState('forward', !(gone() < 1 && sunk) || Date.now() - stuckAt > 1500)
      // 잠긴 채 달리면 서버는 엎드려 헤엄치는 것으로 보아, 물 위에 떠 있어도 눈이 잠겨 숨이 준다
      bot.setControlState('sprint', !bot.entity.isInWater)
      await ctx.sleep(50)
    }
  } finally { bot.clearControlStates() }
}

/**
 * 지금 방향에서 크게 벗어나지 않으면서 물이 가장 적은 방향. 바다에는 동물·나무가 없고 드라운드가 있다.
 * 다만 이미 여러 번 들른 곳이면 물보다도 꺼린다. 나무 없는 섬에서 시작하면 섬만 맴돌다 굶는다.
 * 산으로 올라가는 쪽도 꺼린다. 물을 찾는 중(toWater)이면 반대로 물이 보이는 쪽, 물이 고이는 낮은 쪽을 고른다.
 */
function bestHeading(ctx: Ctx, dist: number, toWater: boolean): number {
  const { bot, memory } = ctx
  const pos = bot.entity.position
  /** 가는 길에 만나는 물의 칸 수(0~4)와 가장 높이 올라야 하는 정도 */
  const look = (heading: number) => {
    let wet = 0, climb = 0, end = -32
    for (const t of [0.25, 0.5, 0.75, 1]) {
      const x = Math.floor(pos.x + Math.cos(heading) * dist * t)
      const z = Math.floor(pos.z + Math.sin(heading) * dist * t)
      for (let y = Math.floor(pos.y) + 32; y > pos.y - 32; y--) {
        const b = at(bot, new Vec3(x, y, z))
        if (!b || isAir(b) || b.name.endsWith('_leaves') || b.name.endsWith('_log')) continue
        if (isLiquid(b)) wet++
        climb = Math.max(climb, y - pos.y)
        if (t === 1) end = y - pos.y
        break
      }
    }
    return (toWater ? end / 10 - wet : wet) + Math.max(0, climb - 4) / 8
  }
  const seen = (heading: number) => {
    const x = pos.x + Math.cos(heading) * dist, z = pos.z + Math.sin(heading) * dist
    return memory.explored.filter((p) => Math.hypot(p.x - x, p.z - z) < 24).length * 1.5
  }
  return [0, 1, -1, 2, -2, 3, -3, 4].map((turn) => ({ h: memory.exploreHeading + (turn * Math.PI) / 4, cost: Math.abs(turn) * 0.4 }))
    .map(({ h, cost }) => ({ h, cost: cost + look(h) + seen(h) }))
    .sort((a, b) => a.cost - b.cost)[0].h
}

/** 물살에 떠밀리지 않게 지금 자리를 지킨다. 돌려준 함수를 부르면 멈춘다. */
export function holdPosition(bot: Bot): () => void {
  const anchor = bot.entity.position.clone()
  const timer = setInterval(() => {
    const away = anchor.minus(bot.entity.position)
    away.y = 0
    const drifted = away.norm() > 0.2
    if (drifted) void bot.look(Math.atan2(-away.x, -away.z), bot.entity.pitch, true)
    bot.setControlState('forward', drifted)
  }, 50)
  return () => { clearInterval(timer); bot.setControlState('forward', false) }
}

/** 물속에서 머리를 공기 중으로 내밀 수 있는 가장 가까운 칸까지, 머리가 지나갈 칸들. 이미 공기 중이면 빈 배열. */
export function airRoute(bot: Bot): Vec3[] | null {
  const start = bot.entity.position.offset(0, 1.62, 0).floored()
  const from = new Map<string, Vec3 | null>([[String(start), null]])
  const queue = [start]
  for (let i = 0; i < queue.length && i < 1500; i++) {
    const c = queue[i]
    if (isAir(at(bot, c))) {
      const route: Vec3[] = []
      for (let p: Vec3 | null = c; p && !p.equals(start); p = from.get(String(p)) ?? null) route.unshift(p)
      return route
    }
    for (const d of [new Vec3(0, 1, 0), ...DIRS, new Vec3(0, -1, 0)]) {
      const n = c.plus(d)
      if (from.has(String(n)) || [n, n.offset(0, -1, 0)].some((p) => !isPassable(at(bot, p)) && !isLiquid(at(bot, p)) || isLava(at(bot, p)))) continue
      from.set(String(n), c)
      queue.push(n)
    }
  }
  return null
}
