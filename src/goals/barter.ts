import type { Entity } from 'prismarine-entity'
import type { Vec3 } from 'vec3'
import { meta } from '../core/compat.ts'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { PEARLS, pearlCount } from '../core/planner.ts'
import { pickup } from '../skills/blocks.ts'
import { mergeNine } from '../skills/clicks.ts'
import { gilded, threats, visible } from '../skills/combat.ts'
import { craft, openStation, reclaimStations, uninterrupted } from '../skills/craft.ts'
import { findBlocks, mineVein } from '../skills/gather.ts'
import { count, equipBestGear, find, snapshot } from '../skills/inventory.ts'
import { goNear } from '../skills/move.ts'
import { routeTo } from '../skills/route.ts'
import { DIRS, touchesLava } from '../skills/world.ts'
import { stockUp, travel } from './blazeRods.ts'

/** 1.16.1에서 금괴 하나가 주는 진주의 기댓값 (423번에 20번, 4~8개) */
const PEARLS_PER_INGOT = 0.284
const BOOTS = 4
/** 한 번에 이보다 많이 모으느라 멀리 가지 않는다. 모자라면 다시 캔다 */
const MAX_GOLD = 44, MIN_GOLD = 12
const ORE_RANGE = 24
/** 금을 캐는 것을 본 피글린은 화를 낸다 */
const WITNESS = 20
const PIGLIN_RANGE = 64
/** 금을 들여다보는 시간(6초)에 줍고 던지는 동작을 더한다 */
const ADMIRE_MS = 7000
const ORE = 'nether_gold_ore'

const gold = (ctx: Ctx) => count(ctx.bot, 'gold_ingot') + Math.floor(count(ctx.bot, 'gold_nugget') / 9)
const baby = (e: Entity) => meta(e, 16) === true || meta(e, 17) === true
const piglins = ({ bot, memory }: Ctx, range = PIGLIN_RANGE) => Object.values(bot.entities)
  .filter((e) => e.name === 'piglin' && e.isValid && !baby(e) && !memory.banned(`piglin${e.id}`) && e.position.distanceTo(bot.entity.position) < range)
  .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))

/** 금광석을 캐 금괴를 만들고, 피글린에게 던져 진주와 실과 흑요석을 받는다. */
export async function barter(ctx: Ctx) {
  const { bot, log } = ctx
  const short = PEARLS - pearlCount(snapshot(bot))
  const want = Math.min(MAX_GOLD, Math.max(MIN_GOLD, Math.ceil((short / PEARLS_PER_INGOT) * 1.1))) + (gilded(bot) ? 0 : BOOTS)
  // 이미 거래를 시작했으면 금이 떨어질 때까지 한다
  const trading = gilded(bot) && count(bot, 'gold_ingot') > 0 && piglins(ctx, 24).length > 0
  if (!trading && gold(ctx) < want) return mineGold(ctx, want)
  await mint(ctx)
  if (!gilded(bot)) throw new SkillFailed('금 부츠를 신지 못함')
  const near = piglins(ctx)
  if (!near.length) return travel(ctx) // 걷다 보면 온다. 굴 밖의 무리는 64칸 안에 들어와야 보인다
  log.event('barter', { piglins: near.length, gold: count(bot, 'gold_ingot') }, `피글린 ${near.length}마리, 금괴 ${count(bot, 'gold_ingot')}개`)
  await approach(ctx, near[0])
  await trade(ctx)
}

async function mineGold(ctx: Ctx, want: number) {
  const { bot, memory, log } = ctx
  await stockUp(ctx)
  const watchers = piglins(ctx, 40)
  const ore = findBlocks(ctx, [ORE], ORE_RANGE, (p) => !memory.banned(p) && !touchesLava(bot, p) && !watchers.some((e) => e.position.distanceTo(p) < WITNESS), 64)[0]
  if (!ore) return travel(ctx, undefined, [ORE])
  const before = gold(ctx)
  if (!(await attempt(routeTo(ctx, besides(ctx, ore)))) || !(await mineVein(ctx, ore))) { memory.ban(ore, 10 * 60_000); return }
  log.event('gold', { have: gold(ctx), want }, `금 ${before} → ${gold(ctx)}/${want}`)
}
/** 광석 곁에서 그나마 안전하게 설 칸 */
const besides = ({ bot }: Ctx, ore: Vec3) => DIRS.map((d) => ore.plus(d)).filter((p) => !touchesLava(bot, p) && !touchesLava(bot, p.offset(0, 1, 0)))
  .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0] ?? ore

/** 조각을 금괴로 뭉치고, 먼저 부츠를 만들어 신는다. 금을 걸친 사람은 피글린이 공격하지 않는다 */
async function mint(ctx: Ctx) {
  const { bot } = ctx
  if (count(bot, 'gold_nugget') >= 9) {
    const table = await openStation(ctx, 'crafting_table')
    await attempt(uninterrupted(mergeNine(bot, table, bot.registry.itemsByName.gold_nugget.id), 25_000, '금괴 만들기'))
    await ctx.sleep(300)
  }
  if (!gilded(bot)) {
    if (!find(bot, 'golden_boots') && !find(bot, 'golden_helmet')) {
      const bootless = !bot.inventory.slots[8]
      await craft(ctx, bootless || count(bot, 'gold_ingot') < 5 ? 'golden_boots' : 'golden_helmet')
    }
    await equipBestGear(ctx)
    const boots = find(bot, 'golden_boots')
    if (!gilded(bot) && boots) await attempt(ctx.guard(bot.equip(boots, 'feet'), 3000, '금 부츠 신기'))
  }
  await attempt(reclaimStations(ctx))
}

async function approach(ctx: Ctx, target: Entity) {
  const { bot, memory } = ctx
  if (target.position.distanceTo(bot.entity.position) < 7 && visible(bot, target)) return
  const goal = target.position.floored()
  if (!(await attempt(routeTo(ctx, goal, undefined, 2))) && !(await attempt(goNear(ctx, goal, 4, 15_000)))) memory.ban(`piglin${target.id}`, 60_000)
}

async function trade(ctx: Ctx) {
  const { bot, log } = ctx
  const busy = new Map<number, number>()
  const pearls = () => count(bot, 'ender_pearl')
  const start = { pearls: pearls(), gold: count(bot, 'gold_ingot'), at: Date.now() }
  let lonely = 0
  try {
    while (count(bot, 'gold_ingot') && pearlCount(snapshot(bot)) < PEARLS) {
      const here = piglins(ctx, 9).filter((e) => visible(bot, e))
      if (!here.length) { if (++lonely > 20) return; await ctx.sleep(250); continue }
      lonely = 0
      const free = here.find((e) => (busy.get(e.id) ?? 0) < Date.now())
      if (free) {
        const ingot = find(bot, 'gold_ingot')!
        await bot.lookAt(free.position.offset(0, 0.4, 0), true)
        await attempt(ctx.guard(bot.toss(ingot.type, null, 1), 3000, '금괴 던지기'))
        busy.set(free.id, Date.now() + ADMIRE_MS)
        ctx.progress()
        await ctx.sleep(200)
        continue
      }
      ctx.progress()
      // 던진 금괴를 도로 줍지 않는다
      if (!threats(bot).length) await attempt(pickup(ctx, 8, (n) => n !== 'gold_ingot' && WANTED.test(n), 2500))
      await ctx.sleep(150)
    }
    // 마지막에 던진 금의 답을 기다린다
    for (const end = Date.now() + ADMIRE_MS; Date.now() < end;) { ctx.progress(); await attempt(pickup(ctx, 8, (n) => WANTED.test(n), 2000)); await ctx.sleep(200) }
  } finally {
    const spent = start.gold - count(bot, 'gold_ingot')
    log.event('barter', { spent, pearls: pearls() - start.pearls, string: count(bot, 'string'), obsidian: count(bot, 'obsidian') },
      `금괴 ${spent}개로 진주 ${pearls() - start.pearls}개 (${Math.round((Date.now() - start.at) / 1000)}초), 실 ${count(bot, 'string')}, 흑요석 ${count(bot, 'obsidian')}`)
  }
}
const WANTED = /^(ender_pearl|string|obsidian|gravel|iron_nugget|gold_ingot)$/
