import type { Vec3 } from 'vec3'
import { SkillFailed, type Ctx } from '../core/context.ts'
import { dig, placeFiller, safeToOpen } from './blocks.ts'
import { stepTo } from './move.ts'
import { DIRS, HARMFUL, at, feet, isLiquid, isPassable, isSolid } from './world.ts'

/** 발 위치에서 수평 1칸 + 수직 dy(-1·0·1)로 나아갈 때 비워야 할 칸과 바닥 */
export function stepPlan(from: Vec3, dir: Vec3, dy: -1 | 0 | 1) {
  const to = from.plus(dir).offset(0, dy, 0)
  const clear = dy === -1 ? [to.offset(0, 2, 0), to.offset(0, 1, 0), to]
    : dy === 0 ? [to.offset(0, 1, 0), to]
      : [from.offset(0, 2, 0), to.offset(0, 1, 0), to]
  return { to, clear, floor: to.offset(0, -1, 0) }
}

/** 계단/굴 한 칸을 파며 전진한다. 용암·물이 닿으면 파지 않고 false를 돌려준다. */
export async function tunnelStep(ctx: Ctx, dir: Vec3, dy: -1 | 0 | 1): Promise<boolean> {
  const { bot } = ctx
  const from = feet(bot)
  const { to, clear, floor } = stepPlan(from, dir, dy)
  for (const c of [...clear, floor]) if (!at(bot, c)) return false
  if (clear.some((c) => !isPassable(at(bot, c)) && !safeToOpen(ctx, c))) return false
  if (clear.some((c) => isLiquid(at(bot, c)))) return false
  try {
    const ground = at(bot, floor)!
    // 바닥이 비었거나 위험하면(동굴 천장·용암·마그마) 디딤돌을 놓고 건넌다
    if (!isSolid(ground)) await placeFiller(ctx, floor)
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

export interface TunnelOptions {
  maxSteps?: number
  /** 한 칸 전진할 때마다 호출. true면 그만 판다. */
  onStep?: () => Promise<boolean> | boolean
}

/** pos 근처(손 닿는 거리)까지 계단식으로 판다. */
export async function tunnelTo(ctx: Ctx, pos: Vec3, range = 2, opts: TunnelOptions = {}) {
  const { bot } = ctx
  let lastDir = DIRS[ctx.memory.mineHeading]
  for (let i = 0, blocked = 0; i < (opts.maxSteps ?? 120); i++) {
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
    if (!moved && ++blocked >= 2) throw new SkillFailed('굴착 경로가 막힘(용암·물·공허)')
    if (opts.onStep && await opts.onStep()) return
  }
  throw new SkillFailed('굴착 거리 초과')
}

/** 고정 방향으로 전진(필요하면 하강/상승)한다. 막히면 방향을 90도 튼다. */
export async function tunnelAlong(ctx: Ctx, steps: number, dyFor: () => -1 | 0 | 1, onStep: () => Promise<boolean> | boolean) {
  const { memory } = ctx
  const hasPickaxe = () => ctx.bot.inventory.items().some((i) => i.name.endsWith('_pickaxe'))
  const started = hasPickaxe()
  for (let i = 0; i < steps; i++) {
    // 맨손으로는 돌 한 칸에 7초가 넘게 걸린다. 도중에 부러졌으면 멈추고 도구 단계로 돌아가 새로 만든다
    if (started && !hasPickaxe()) throw new SkillFailed('곡괭이가 부러짐')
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
    if (!ok) throw new SkillFailed('사방이 막혀 굴착 불가')
    if (await onStep()) return
  }
}
