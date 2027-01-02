import type { Vec3 } from 'vec3'
import type { Interrupt } from '../core/engine.ts'
import { attempt, type Ctx } from '../core/context.ts'
import { dig, safeToOpen } from '../skills/blocks.ts'
import { explore } from '../skills/move.ts'
import { offPerch } from '../skills/leap.ts'
import { DIRS, HARMFUL, at, dimensionOf, feet, isLiquid, isSolid } from '../skills/world.ts'

const STUCK_MS = 10_000

/**
 * 10초 넘게 좌표도 안 바뀌고 작업 진척(채굴·제작·대기 신호)도 없으면 발동.
 * 1회차: 경로 재계산 → 2회차: 주변 블록 파기 → 3회차부터: 랜덤 이동
 */
export function stuck(): Interrupt {
  let anchor: Vec3 | null = null
  let level = 0
  let escapedFrom: Vec3 | null = null
  return {
    name: '끼임 탈출',
    priority: 30,
    should(ctx) {
      const pos = ctx.bot.entity.position
      if (!anchor || anchor.distanceTo(pos) > 1) { anchor = pos.clone(); ctx.progress() }
      return Date.now() - ctx.lastProgress > STUCK_MS
    },
    async run(ctx) {
      const { bot } = ctx
      if (escapedFrom && escapedFrom.distanceTo(bot.entity.position) > 4) level = 0
      escapedFrom = bot.entity.position.clone()
      level++
      const action = level === 1 ? '경로 재계산' : level === 2 ? '주변 블록 파기' : '랜덤 이동'
      ctx.log.event('stuck', { level, pos: feet(bot), action }, `${action} (${level}회차)`)
      // 이 시점에 기존 태스크는 이미 중단되었으므로, 1회차는 돌아가기만 해도 경로를 새로 짠다
      await freeBody(ctx)
      if (dimensionOf(bot) === 'overworld' && await attempt(offPerch(ctx)) && feet(bot).y < escapedFrom.y - 3) { ctx.progress(); return }
      if (level === 2) await digAround(ctx)
      if (level >= 3) { await digAround(ctx); await wiggle(ctx); await explore(ctx); if (level >= 5) level = 0 }
      ctx.progress()
    },
  }
}

/** 몸이 걸친 칸에 종유석 같은 가는 블록이 있으면 길찾기도 한 칸 이동도 거기서 꼼짝 못 한다 */
async function freeBody(ctx: Ctx) {
  const { bot } = ctx
  const p = bot.entity.position
  const cells = new Map([0, 1].flatMap((y) => [-0.31, 0.31].flatMap((x) => [-0.31, 0.31].map((z) => p.offset(x, y + 0.01, z).floored()))).map((c) => [String(c), c]))
  for (const c of cells.values()) if (isSolid(at(bot, c)) && safeToOpen(ctx, c)) await attempt(dig(ctx, c))
}

async function digAround(ctx: Ctx) {
  const f = feet(ctx.bot)
  let dug = 0
  for (const p of [f.offset(0, 2, 0), ...DIRS.flatMap((d) => [f.plus(d).offset(0, 1, 0), f.plus(d)])]) {
    if (dug >= 2) return
    if (isSolid(at(ctx.bot, p)) && safeToOpen(ctx, p) && await attempt(dig(ctx, p))) dug++
  }
}

async function wiggle(ctx: Ctx) {
  const { bot } = ctx
  // 뛰어오르면 가장자리 보호가 듣지 않으므로, 네 칸 안에 낭떠러지나 용암이 있는 쪽으로는 뛰지 않는다
  const from = bot.entity.position
  const safe = Array.from({ length: 12 }, () => Math.random() * Math.PI * 2).find((yaw) => [1, 2, 3, 4].every((n) => {
    const p = from.offset(-Math.sin(yaw) * n, 0, -Math.cos(yaw) * n)
    const floor = [0, 1, 2, 3].map((d) => at(bot, p.offset(0, -d, 0).floored())).find((b) => isSolid(b) || isLiquid(b))
    return isSolid(at(bot, p.floored())) || (isSolid(floor ?? null) && !HARMFUL.has(floor!.name))
  }))
  if (safe === undefined) return
  await bot.look(safe, 0, true)
  bot.setControlState('forward', true)
  bot.setControlState('jump', true)
  await ctx.sleep(1200)
  bot.clearControlStates()
}
