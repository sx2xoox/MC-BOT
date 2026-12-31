import type { Interrupt } from '../core/engine.ts'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { dig, placeFiller } from '../skills/blocks.ts'
import { explore, goNear, goTo, goals, nearestStandable, stepTo } from '../skills/move.ts'
import { DIRS, HARMFUL, at, feet, isAir, isLava, isLiquid, isSolid, touchesLava } from '../skills/world.ts'

const head = (ctx: Ctx) => feet(ctx.bot).offset(0, 1, 0)
const falling = (name = '') => /sand|gravel|concrete_powder/.test(name)

/** 용암·불·선인장 등에 닿음 → 가장 가까운 안전한 칸으로 탈출하고 흘러오는 용암은 막는다. */
export const lava: Interrupt = {
  name: '용암/화상 회피',
  priority: 100,
  should: ({ bot }) => {
    const f = feet(bot)
    if ([f, f.offset(0, 1, 0)].some((p) => HARMFUL.has(at(bot, p)?.name ?? ''))) return true
    // 바로 옆 칸이 용암이면 한 걸음만 잘못 디뎌도 빠진다
    return DIRS.some((d) => isLava(at(bot, f.plus(d))) || isLava(at(bot, f.plus(d).offset(0, 1, 0))))
  },
  async run(ctx) {
    const { bot } = ctx
    const f = feet(bot)
    const inside = HARMFUL.has(at(bot, f)?.name ?? '')
    if (!inside) {
      for (const d of DIRS) for (const y of [0, 1]) {
        const p = f.plus(d).offset(0, y, 0)
        if (isLava(at(bot, p))) await attempt(placeFiller(ctx, p))
      }
      if (!this.should(ctx)) return
    }
    const safe = nearestStandable(bot, 6, (p) => !p.equals(f))
    if (!safe) { bot.setControlState('jump', true); await ctx.sleep(400); throw new SkillFailed('안전한 칸 없음') }
    if (inside) {
      // 용암 속에서는 길찾기 계산을 기다릴 여유가 없다: 곧장 점프하며 직진
      const end = Date.now() + 2500
      while (Date.now() < end && this.should(ctx)) {
        await bot.lookAt(safe.offset(0.5, 1.6, 0.5), true)
        bot.setControlState('forward', true); bot.setControlState('jump', true); bot.setControlState('sprint', true)
        await ctx.sleep(50)
      }
      bot.clearControlStates()
    } else if (!(await attempt(goNear(ctx, safe, 0, 4000)))) await stepTo(ctx, safe)
  },
}

/** 산소 부족 → 위로 헤엄친 뒤 뭍으로 */
export const drowning: Interrupt = {
  name: '익사 회피',
  priority: 95,
  should: ({ bot }) => (bot.oxygenLevel ?? 20) <= 12 && isLiquid(at(bot, bot.entity.position.offset(0, 1.62, 0).floored())),
  async run(ctx) {
    const { bot } = ctx
    const end = Date.now() + 15_000
    try {
      while (Date.now() < end && ((bot.oxygenLevel ?? 20) < 18 || isLiquid(at(bot, head(ctx))))) {
        bot.setControlState('jump', true)
        const above = head(ctx).offset(0, 1, 0)
        if (isSolid(at(bot, above))) {
          // 머리 위가 막혔으면 뚫거나 옆으로 빠진다
          await attempt(dig(ctx, above))
          await bot.look(bot.entity.yaw + 0.8, 0, true)
          bot.setControlState('forward', true)
        }
        await ctx.sleep(100)
      }
    } finally { bot.clearControlStates() }
    const shore = nearestStandable(bot, 12)
    if (shore && await attempt(goTo(ctx, new goals.GoalBlock(shore.x, shore.y, shore.z), 15_000))) return
    if (!(await climbOut(ctx))) await explore(ctx)
  },
}

/** 물가가 벽뿐이면 수면 위 벽을 두 칸 파서 올라선다. */
async function climbOut(ctx: Ctx): Promise<boolean> {
  const { bot } = ctx
  const floating = setInterval(() => bot.setControlState('jump', true), 50)
  try {
    for (const d of DIRS) for (const up of [0, 1]) {
      const to = feet(bot).plus(d).offset(0, up, 0)
      if (!isSolid(at(bot, to.offset(0, -1, 0))) || isLiquid(at(bot, to)) || [to, to.offset(0, 1, 0)].some((p) => touchesLava(bot, p))) continue
      const opened = await attempt(dig(ctx, to.offset(0, 1, 0))) && await attempt(dig(ctx, to))
      if (opened && await attempt(stepTo(ctx, to))) return true
    }
    return false
  } finally { clearInterval(floating); bot.clearControlStates() }
}

/** 모래·자갈에 파묻힘 → 머리부터 파낸다 */
export const embedded: Interrupt = {
  name: '매몰 탈출',
  priority: 90,
  should: ({ bot }) => {
    const b = at(bot, feet(bot).offset(0, 1, 0))
    return isSolid(b) && !isAir(b) && falling(b!.name)
  },
  async run(ctx) { await dig(ctx, head(ctx)); await attempt(dig(ctx, feet(ctx.bot))) },
}
