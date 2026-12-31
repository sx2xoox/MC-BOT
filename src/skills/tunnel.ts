import type { Bot } from 'mineflayer'
import type { Vec3 } from 'vec3'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { dig, gatherFiller, placeFiller, safeToOpen } from './blocks.ts'
import { equipToolFor, fillerCount } from './inventory.ts'
import { centerOn, stepTo } from './move.ts'
import { DIRS, FACES, HARMFUL, at, feet, isLava, isLiquid, isPassable, isSolid, touchesLava } from './world.ts'

/** 발 위치에서 수평 1칸 + 수직 dy(-1·0·1)로 나아갈 때 비워야 할 칸과 바닥 */
export function stepPlan(from: Vec3, dir: Vec3, dy: -1 | 0 | 1) {
  const to = from.plus(dir).offset(0, dy, 0)
  const clear = dy === -1 ? [to.offset(0, 2, 0), to.offset(0, 1, 0), to]
    : dy === 0 ? [to.offset(0, 1, 0), to]
      : [from.offset(0, 2, 0), to.offset(0, 1, 0), to]
  return { to, clear, floor: to.offset(0, -1, 0) }
}

const FILLER_RESERVE = 2

/** 계단/굴 한 칸을 파며 전진한다. 용암·물이 닿으면 파지 않고 false를 돌려준다. */
export async function tunnelStep(ctx: Ctx, dir: Vec3, dy: -1 | 0 | 1): Promise<boolean> {
  const { bot } = ctx
  const from = feet(bot)
  const { to, clear, floor } = stepPlan(from, dir, dy)
  for (const c of [...clear, floor]) if (!at(bot, c)) return false
  if (clear.some((c) => !isPassable(at(bot, c)) && !safeToOpen(ctx, c))) return false
  if (clear.some((c) => isLiquid(at(bot, c)) || at(bot, c)!.name === 'nether_portal')) return false // 포탈을 스치면 다른 차원으로 넘어간다
  try {
    const ground = at(bot, floor)!
    // 바닥이 비었거나 위험하면(동굴 천장·용암·마그마) 디딤돌을 놓고 건넌다
    if (!isSolid(ground)) {
      // 마지막 돌까지 써서 허공으로 나가면 돌아올 길도, 캘 벽도 없다. 아직 바위 곁일 때 멈춰 돌부터 채운다
      if (fillerCount(bot) <= FILLER_RESERVE) return false
      await attempt(centerOn(ctx, from)) // 몸이 옆 칸에 걸쳐 있으면 서버가 설치를 거부한다
      await placeFiller(ctx, floor)
    }
    else if (HARMFUL.has(ground.name)) return false
    if (!isSolid(at(bot, floor))) return false
    for (const c of clear) await dig(ctx, c)
    await stepTo(ctx, to)
    return true
  } catch (err) {
    if (err instanceof SkillFailed) return false
    throw err
  }
}

/**
 * 물가에서는 벽이 전부 물에 닿아 있어 팔 곳이 없다. 다음 칸과 그 둘레의 물을 잡석으로 메운 뒤 파고 나간다.
 * 용암이 가까운 쪽은 건드리지 않는다.
 */
export async function pushThroughWater(ctx: Ctx, headings: Vec3[], dys: (-1 | 0 | 1)[]): Promise<boolean> {
  const { bot } = ctx
  const from = feet(bot)
  const body = [from, from.offset(0, 1, 0)]
  const mine = (c: Vec3) => body.some((b) => b.equals(c))
  // 떠 있거나 물살에 밀리는 중에 메우면 제 머리 칸을 막아 버린다
  const planted = () => feet(bot).equals(from) && isSolid(at(bot, from.offset(0, -1, 0)))
  for (const dy of dys) for (const dir of headings) {
    if (!planted()) return false
    const { to, clear, floor } = stepPlan(from, dir, dy)
    const cells = [...clear, ...clear.flatMap((c) => FACES.map((f) => c.plus(f)))].filter((c) => !mine(c))
    if (cells.some((c) => !at(bot, c) || isLava(at(bot, c)) || touchesLava(bot, c))) continue
    const wet = cells.filter((c, i) => isLiquid(at(bot, c)) && cells.findIndex((o) => o.equals(c)) === i)
    if (wet.length > 10 || wet.length + 3 > fillerCount(bot)) continue
    for (const c of wet) if (planted()) await attempt(placeFiller(ctx, c))
    if (planted() && !isSolid(at(bot, floor))) await attempt(placeFiller(ctx, floor))
    if (!isSolid(at(bot, floor)) || HARMFUL.has(at(bot, floor)!.name)) continue
    if (cells.some((c) => isLiquid(at(bot, c)))) continue // 다 메우지 못했다
    let moved = true
    for (const c of clear) moved = moved && await attempt(dig(ctx, c))
    if (!moved || !(await attempt(stepTo(ctx, to)))) continue
    if (feet(bot).equals(to)) for (const b of body) if (!clear.some((c) => c.equals(b))) await attempt(placeFiller(ctx, b)) // 따라 들어오는 물을 끊는다
    return true
  }
  return false
}

export interface TunnelOptions {
  maxSteps?: number
  /** 한 칸 전진할 때마다 호출. true면 그만 판다. */
  onStep?: () => Promise<boolean> | boolean
}

/** 맨손으로는 돌 한 칸에 7초가 넘게 걸린다. 도중에 곡괭이가 부러졌으면 멈추고 도구 단계로 돌아가 새로 만들게 한다. */
function pickaxeGuard(ctx: Ctx): () => void {
  const has = () => ctx.bot.inventory.items().some((i) => i.name.endsWith('_pickaxe'))
  const started = has()
  return () => { if (started && !has()) throw new SkillFailed('곡괭이가 부러짐') }
}

/** 디딤돌이 떨어지면 허공 앞에서 한 칸도 못 나아가고 같은 자리를 맴돈다. 거의 다 썼으면 곁의 벽에서 채운다. */
function fillerGuard(ctx: Ctx): () => Promise<void> {
  let next = 0
  return async () => {
    if (fillerCount(ctx.bot) > FILLER_RESERVE || Date.now() < next) return
    next = Date.now() + 10_000 // 잡석이 안 나오는 지형에서 헛돌지 않게
    await gatherFiller(ctx, 8)
  }
}

/** pos 근처(손 닿는 거리)까지 계단식으로 판다. */
export async function tunnelTo(ctx: Ctx, pos: Vec3, range = 2, opts: TunnelOptions = {}) {
  const { bot } = ctx
  let lastDir = DIRS[ctx.memory.mineHeading]
  const checkPickaxe = pickaxeGuard(ctx)
  const checkFiller = fillerGuard(ctx)
  for (let i = 0, blocked = 0; i < (opts.maxSteps ?? 120); i++) {
    checkPickaxe()
    await checkFiller()
    const p = feet(bot)
    const d = pos.minus(p)
    if (Math.abs(d.x) + Math.abs(d.z) <= range && Math.abs(d.y) <= range) return
    const dy = Math.sign(Math.abs(d.y) <= 1 && Math.abs(d.x) + Math.abs(d.z) > range ? 0 : d.y) as -1 | 0 | 1
    const horizontal = Math.abs(d.x) + Math.abs(d.z)
    // 목표와 가까워지는 방향 우선, 수평이 맞으면 제자리 나선 계단
    const score = (v: Vec3) => {
      const toward = v.x * d.x + v.z * d.z
      return (horizontal <= 1 ? 0 : toward) + (v.equals(lastDir) ? 0.5 : 0)
    }
    const dirs = [...DIRS].sort((a, b) => score(b) - score(a))
    if (horizontal <= 1 && dy !== 0) { // 나선: 매번 90도 회전
      const turn = DIRS[(DIRS.findIndex((v) => v.equals(lastDir)) + 1) % 4]
      dirs.splice(dirs.indexOf(turn), 1); dirs.unshift(turn)
    }
    let moved = false
    for (const dir of dirs) {
      if (await tunnelStep(ctx, dir, dy) || (dy !== 0 && await tunnelStep(ctx, dir, 0))) { lastDir = dir; moved = true; break }
    }
    if (!moved) moved = await pushThroughWater(ctx, dirs, dy ? [dy, 0] : [0, 1])
    if (!moved && ++blocked >= 2) throw new SkillFailed('굴착 경로가 막힘(용암·물·공허)')
    if (opts.onStep && await opts.onStep()) return
  }
  throw new SkillFailed('굴착 거리 초과')
}

/** 고정 방향으로 전진(필요하면 하강/상승)한다. 막히면 방향을 90도 튼다. */
export async function tunnelAlong(ctx: Ctx, steps: number, dyFor: () => -1 | 0 | 1, onStep: () => Promise<boolean> | boolean) {
  const { memory } = ctx
  const checkPickaxe = pickaxeGuard(ctx)
  const checkFiller = fillerGuard(ctx)
  for (let i = 0; i < steps; i++) {
    checkPickaxe()
    await checkFiller()
    const dy = dyFor()
    const advance = async (options: (-1 | 0 | 1)[]) => {
      for (const turn of [0, 1, 3, 2]) {
        const heading = (memory.mineHeading + turn) % 4
        for (const step of options) {
          if (await tunnelStep(ctx, DIRS[heading], step)) { memory.mineHeading = heading; return true }
        }
      }
      return false
    }
    // 원하는 높이로 못 가면(물·용암 옆) 오르내려서라도 빠져나간다
    const ok = await advance(dy ? [dy, 0] : [0]) || await advance(dy ? [-dy as -1 | 1] : [1, -1])
      || await pushThroughWater(ctx, [0, 1, 3, 2].map((t) => DIRS[(memory.mineHeading + t) % 4]), [1, 0])
    if (!ok) throw new SkillFailed('사방이 막혀 굴착 불가')
    if (await onStep()) return
  }
}

/** 그 걸음이 바위 속에서만 이어지는가. 새로 뚫리는 칸이 빈 곳과 맞닿으면 몹에게 길을 열어 주게 된다. */
export function inRock(bot: Bot, from: Vec3, dir: Vec3, dy: -1 | 0 | 1): boolean {
  const { to, clear, floor } = stepPlan(from, dir, dy)
  const back = new Set([from, from.offset(0, 1, 0)].map(String))
  return isSolid(at(bot, floor)) && clear.every((c) => isSolid(at(bot, c)) || back.has(String(c))) &&
    [to, to.offset(0, 1, 0)].every((c) => FACES.every((f) => back.has(String(c.plus(f))) || clear.some((k) => k.equals(c.plus(f))) || isSolid(at(bot, c.plus(f)))))
}

/**
 * 같은 높이로 곧게 달리면서 세 칸 앞까지 미리 캔다. 한 칸씩 파고 서는 것보다 몇 배 빠르다.
 * 앞에 용암·물·빈 바닥이 있으면 그 앞 칸에서 멈춘다. 나아간 칸 수를 돌려준다.
 */
export async function dash(ctx: Ctx, dir: Vec3, steps: number, stop: () => boolean): Promise<number> {
  const { bot } = ctx
  const start = feet(bot)
  const column = (n: number) => { const p = start.plus(dir.scaled(n)); return [p.offset(0, 1, 0), p] }
  const ok = (n: number) => {
    const floor = at(bot, start.plus(dir.scaled(n)).offset(0, -1, 0))
    return isSolid(floor) && !HARMFUL.has(floor!.name) &&
      column(n).every((c) => isPassable(at(bot, c)) ? !touchesLava(bot, c) : isSolid(at(bot, c)) && safeToOpen(ctx, c))
  }
  const open = (n: number) => column(n).every((c) => isPassable(at(bot, c)))
  const progress = () => { const p = bot.entity.position; return (p.x - start.x - 0.5) * dir.x + (p.z - start.z - 0.5) * dir.z }
  const yaw = Math.atan2(-dir.x, -dir.z)
  const from = progress()
  let limit = steps
  let lastMove = Date.now(), last = from
  try {
    await stepTo(ctx, start) // 가운데에서 출발해야 벽에 쓸리지 않는다
    while (Date.now() - lastMove < 2500) {
      ctx.check()
      const here = progress()
      if (here > last + 0.3) { last = here; lastMove = Date.now(); ctx.progress() }
      const next = Math.floor(here + 0.5) + 1
      for (let n = next; n < next + 3 && n <= limit; n++) if (!ok(n)) limit = n - 1
      if (stop()) limit = Math.min(limit, next)
      if (here > limit - 0.15 || feet(bot).y !== start.y) break
      await bot.look(yaw, 0, true)
      bot.setControlState('forward', open(next) || here < next - 1)
      const target = [next, next + 1, next + 2].filter((n) => n <= limit).flatMap(column).find((c) => !isPassable(at(bot, c)))
      if (target) {
        const block = at(bot, target)!
        await equipToolFor(ctx, block)
        await ctx.guard(bot.dig(block, 'ignore' as never), 8000, `${block.name} 캐기`)
      } else await ctx.sleep(30)
    }
  } catch (err) {
    if (!(err instanceof SkillFailed)) throw err
  } finally { bot.clearControlStates() }
  return Math.max(0, Math.round(progress() - from))
}
