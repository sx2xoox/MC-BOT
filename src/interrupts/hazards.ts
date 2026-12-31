import type { Bot } from 'mineflayer'
import { Vec3 } from 'vec3'
import type { Interrupt } from '../core/engine.ts'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { dig, inReach, placeFiller } from '../skills/blocks.ts'
import { fillBucket, pourWater } from '../skills/bucket.ts'
import { findBlocks } from '../skills/gather.ts'
import { count } from '../skills/inventory.ts'
import { airRoute, explore, goNear, goTo, goals, nearestStandable, stepTo, swimTo } from '../skills/move.ts'
import { DIRS, HARMFUL, at, dimensionOf, feet, isAir, isLava, isLiquid, isPassable, isSolid, touchesLava, touchesLiquid } from '../skills/world.ts'

const head = (ctx: Ctx) => feet(ctx.bot).offset(0, 1, 0)
const falling = (name = '') => /sand|gravel|concrete_powder/.test(name)

/** 용암·불·선인장 등에 닿음 → 가장 가까운 안전한 칸으로 탈출하고 흘러오는 용암은 막는다. */
export const lava: Interrupt = {
  name: '용암/화상 회피',
  priority: 100,
  should: ({ bot }) => {
    const f = feet(bot)
    if ([f, f.offset(0, 1, 0)].some((p) => HARMFUL.has(at(bot, p)?.name ?? ''))) return true
    // 용암 표면에서 떠오른 순간에는 몸이 공기 중에 있어도 아직 빠져 있는 것이다
    if (isLava(at(bot, f.offset(0, -1, 0)))) return true
    // 바로 옆 칸이 용암이면 한 걸음만 잘못 디뎌도 빠진다
    return DIRS.some((d) => isLava(at(bot, f.plus(d))) || isLava(at(bot, f.plus(d).offset(0, 1, 0))))
  },
  async run(ctx) {
    const { bot } = ctx
    const f = feet(bot)
    const inside = [f, f.offset(0, -1, 0)].some((p) => isLava(at(bot, p))) || HARMFUL.has(at(bot, f)?.name ?? '')
    if (!inside) {
      for (const d of DIRS) for (const y of [0, 1]) {
        const p = f.plus(d).offset(0, y, 0)
        if (isLava(at(bot, p))) await attempt(placeFiller(ctx, p))
      }
      if (!this.should(ctx)) return
    }
    if (inside) return escapeLava(ctx)
    const safe = nearestStandable(bot, 6, (p) => !p.equals(f))
    if (!safe) { bot.setControlState('jump', true); await ctx.sleep(400); throw new SkillFailed('안전한 칸 없음') }
    if (!(await attempt(goNear(ctx, safe, 0, 4000)))) await stepTo(ctx, safe)
  },
}

/**
 * 용암 속에서는 길찾기 계산을 기다릴 여유가 없다. 보이는 뭍으로 점프하며 직진하고,
 * 바로 못 나가면 발밑과 진행 방향의 용암을 블록으로 메워 딛고 올라선다.
 */
async function escapeLava(ctx: Ctx) {
  const { bot } = ctx
  const started = Date.now()
  // 점프를 누르고 있어 onGround는 믿을 수 없다(물속이면 영원히 false). 발밑이 단단한 블록이면 나온 것이다
  const out = () => { const f = feet(bot); return !isLava(at(bot, f)) && (isSolid(at(bot, f.offset(0, -1, 0))) || at(bot, f)?.name === 'water') }
  let nextFill = started + 300
  try {
    while (Date.now() - started < 12_000 && !out()) {
      const refuge = lavaRefuge(bot)
      const shore = refuge?.shore
      if (refuge?.dig && inReach(ctx, refuge.dig)) await attempt(ctx.guard(dig(ctx, refuge.dig), 3000, '머리 위 트기'))
      if (refuge) await bot.lookAt(new Vec3(refuge.aim.x + 0.5, bot.entity.position.y + 1.62, refuge.aim.z + 0.5), true)
      // 바로 옆이 뭍이면 블록을 놓느라 고개를 돌리는 것보다 그냥 올라가는 편이 빠르다
      if (refuge && refuge.aim === refuge.shore && Date.now() < started + 1500) nextFill = Math.max(nextFill, Date.now() + 100)
      bot.setControlState('jump', true)
      bot.setControlState('forward', !!shore)
      bot.setControlState('sprint', !!shore)
      await ctx.sleep(50)
      if (Date.now() < nextFill) continue
      nextFill = Date.now() + 300
      const f = feet(bot)
      const pos = bot.entity.position
      // 올라설 곳이 없으면(벽이 두 칸) 몸이 닿지 않는 옆 용암 칸을 메워 발판으로 삼는다
      const beside = DIRS.filter((d) => pos.minus(f.offset(0.5, 0, 0.5)).dot(d) <= 0.2).map((d) => f.plus(d))
      const ahead = shore && DIRS.reduce((a, b) => (shore.minus(f).dot(b) > shore.minus(f).dot(a) ? b : a))
      const cells = [f.offset(0, -1, 0), ...(ahead ? [f.plus(ahead).offset(0, -1, 0), f.plus(ahead)] : []), ...beside]
      const hole = cells.find((p) => isLava(at(bot, p)) && !isSolid(at(bot, p.offset(0, 1, 0))))
      if (hole) await attempt(ctx.guard(placeFiller(ctx, hole), 800, '용암 메우기'))
    }
  } finally { bot.clearControlStates(); ctx.progress() }
  if (!out()) throw new SkillFailed('용암에서 나오지 못함')
  // 메운 블록 위는 여전히 용암 한가운데이므로 뭍까지 건너간다
  const nearLava = (p: Vec3) => [-1, 0, 1].some((x) => [-1, 0, 1].some((z) => isLava(at(bot, p.offset(x, -1, z)))))
  const dry = nearestStandable(bot, 16, (p) => !nearLava(p))
  if (dry && await attempt(goTo(ctx, new goals.GoalBlock(dry.x, dry.y, dry.z), 6000))) return
  // 물살이 용암 쪽으로 밀어 못 가면 손 닿는 용암부터 메워 다시 빠질 곳을 없앤다
  const f = feet(bot)
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) for (const y of [0, -1]) {
    const p = f.offset(x, y, z)
    if (isLava(at(bot, p))) await attempt(ctx.guard(placeFiller(ctx, p), 1500, '용암 메우기'))
  }
}

const burning = (bot: Bot) => ((Number((bot.entity.metadata as unknown[])?.[0]) || 0) & 1) === 1
const inWater = (bot: Bot) => at(bot, feet(bot))?.name === 'water'
const WATER_RUN = 10
const nearWater = (ctx: Ctx) => findBlocks(ctx, ['water'], WATER_RUN, (p) => isSolid(at(ctx.bot, p.offset(0, -1, 0))) && !isSolid(at(ctx.bot, p.offset(0, 1, 0))))[0]
let douseRetryAt = 0

/** 용암에서 나와도 불은 15초 남아 갑옷과 상관없이 체력을 15까지 깎는다. 발밑에 물을 붓거나 가까운 물로 뛰어들어 끈다. */
export const fire: Interrupt = {
  name: '불 끄기',
  priority: 98,
  should: (ctx) => burning(ctx.bot) && !inWater(ctx.bot) && Date.now() > douseRetryAt && dimensionOf(ctx.bot) !== 'the_nether' &&
    (count(ctx.bot, 'water_bucket') > 0 || !!nearWater(ctx)),
  async run(ctx) {
    const { bot } = ctx
    douseRetryAt = Date.now() + 2000 // 실패해도 도망·전투가 막히지 않게
    const f = feet(bot)
    if (count(bot, 'water_bucket') && isAir(at(bot, f)) && isSolid(at(bot, f.offset(0, -1, 0)))) {
      if (await attempt(pourWater(ctx, f))) {
        for (let t = 0; t < 10 && burning(bot); t++) await ctx.sleep(50)
        await attempt(fillBucket(ctx))
        return
      }
    }
    const water = nearWater(ctx)
    if (water) await attempt(goTo(ctx, new goals.GoalBlock(water.x, water.y, water.z), 5000, 'combat'))
    for (let t = 0; t < 10 && burning(bot); t++) await ctx.sleep(50)
  },
}

/**
 * 용암 칸을 따라 올라설 수 있는 가장 가까운 뭍까지의 길. shore는 올라설 칸, aim은 지금 향할 칸.
 * 머리가 걸리는 틈뿐이면 dig에 먼저 파낼 칸을 담는다.
 * 게임 규칙상 한 칸 위로 튀어 오르려면 올라갈 자리에 액체가 닿지 않아야 하므로 물가와 모서리는 고르지 않는다.
 */
export function lavaRefuge(bot: Bot): { shore: Vec3; aim: Vec3; dig?: Vec3 } | null {
  const f = feet(bot)
  const start = isLava(at(bot, f)) || !isLava(at(bot, f.offset(0, -1, 0))) ? f : f.offset(0, -1, 0)
  const free = (p: Vec3) => { const b = at(bot, p); return isPassable(b) && !isLiquid(b) }
  const from = new Map<string, Vec3 | null>([[String(start), null]])
  const queue = [start]
  let tight: { shore: Vec3; aim: Vec3; dig: Vec3 } | null = null
  const toward = (c: Vec3, shore: Vec3) => {
    let aim = shore
    for (let p: Vec3 | null = c; p && !p.equals(start); p = from.get(String(p)) ?? null) aim = p
    return { shore, aim }
  }
  for (let i = 0; i < queue.length && i < 400; i++) {
    const c = queue[i]
    for (const d of DIRS) {
      const level = c.plus(d)
      const up = level.offset(0, 1, 0)
      const ledge = isSolid(at(bot, level)) && !HARMFUL.has(at(bot, level)!.name) && free(up) && free(c.offset(0, 1, 0))
      const low = [c.offset(0, 2, 0), up.offset(0, 1, 0)].filter((p) => !free(p))
      const climb = ledge && !low.length
      if (ledge && !tight && low.length === 1 && isSolid(at(bot, low[0])) && !touchesLiquid(bot, low[0])) tight = { ...toward(c, up), dig: low[0] }
      const walk = !isLava(at(bot, level)) && !isSolid(at(bot, level)) && isSolid(at(bot, level.offset(0, -1, 0))) && !isSolid(at(bot, up))
      if (climb || walk) {
        return toward(c, climb ? up : level)
      }
    }
    for (const d of DIRS) {
      const n = c.plus(d)
      if (from.has(String(n)) || !isLava(at(bot, n)) || isSolid(at(bot, n.offset(0, 1, 0)))) continue
      from.set(String(n), c)
      queue.push(n)
    }
  }
  return tight
}

/** 산소 부족 → 위로 헤엄친 뒤 뭍으로 */
export const drowning: Interrupt = {
  name: '익사 회피',
  priority: 95,
  should: ({ bot }) => (bot.oxygenLevel ?? 20) <= 15 && isLiquid(at(bot, bot.entity.position.offset(0, 1.62, 0).floored())),
  async run(ctx) {
    const { bot } = ctx
    const end = Date.now() + 15_000
    try {
      while (Date.now() < end && ((bot.oxygenLevel ?? 20) < 18 || isLiquid(at(bot, head(ctx))))) {
        const route = airRoute(bot)
        const next = route?.find((p) => Math.hypot(p.x + 0.5 - bot.entity.position.x, p.z + 0.5 - bot.entity.position.z) > 0.3 || p.y !== head(ctx).y)
        // 좁은 물굴에서는 몸 높이가 다음 칸과 맞아야 턱에 걸리지 않는다. 옆으로 갈 때는 떠오르지 않고 높이를 지킨다
        bot.setControlState('jump', !next || bot.entity.position.y < next.y - 1 + 0.1)
        const above = head(ctx).offset(0, 1, 0)
        if (route) {
          const aside = !!next && Math.hypot(next.x + 0.5 - bot.entity.position.x, next.z + 0.5 - bot.entity.position.z) > 0.2
          if (aside) await bot.lookAt(new Vec3(next.x + 0.5, bot.entity.position.y + 1.62, next.z + 0.5), true)
          bot.setControlState('forward', aside)
        } else if (isSolid(at(bot, above))) {
          // 머리 위가 막혔으면 뚫거나 옆으로 빠진다
          await attempt(dig(ctx, above))
          await bot.look(bot.entity.yaw + 0.8, 0, true)
          bot.setControlState('forward', true)
        }
        await ctx.sleep(100)
      }
    } finally { bot.clearControlStates() }
    const shore = nearestStandable(bot, 12)
    if (shore && await swimTo(ctx, shore)) return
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
