import type { Entity } from 'prismarine-entity'
import { Vec3 } from 'vec3'
import { dropName, meta } from '../core/compat.ts'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { netherSpots } from '../core/seedmap.ts'
import { PEARLS, pearlCount, woodUnits } from '../core/planner.ts'
import { pickup } from '../skills/blocks.ts'
import { mergeNine } from '../skills/clicks.ts'
import { gilded, threats, truced, visible } from '../skills/combat.ts'
import { craft, openStation, reclaimStations, uninterrupted } from '../skills/craft.ts'
import { findBlocks, mineVein } from '../skills/gather.ts'
import { count, dropJunk, equipBestGear, find, snapshot } from '../skills/inventory.ts'
import { goNear } from '../skills/move.ts'
import { routeTo } from '../skills/route.ts'
import { DIRS, at, isEnclosed, piglinWithin, isLava, touchesLava } from '../skills/world.ts'
import { coolOff, melt, raidVault } from './vault.ts'
import { SIGHT, stockUp, travel } from './blazeRods.ts'
import { stockPicks, stockStems } from '../skills/picks.ts'

/** 1.16.1에서 금괴 하나가 주는 진주의 기댓값 (423번에 20번, 4~8개) */
const PEARLS_PER_INGOT = 0.284
const BOOTS = 4
/** 한 번에 이보다 많이 모으느라 멀리 가지 않는다. 모자라면 다시 캔다 */
const MAX_GOLD = 44, MIN_GOLD = 12
const ORE_RANGE = 24
/** 금을 캐는 것을 본 피글린은 화를 낸다 */
const WITNESS = 20
/** 천장 가까이를 파고 다니므로 수평으로 잰다 */
const PIGLIN_RANGE = 72
const GIVE_RANGE = 5
/** 이 안의 피글린은 따라붙는다 */
const CHASE_RANGE = 20
/** 이만큼 아무도 없으면 다른 피글린을 찾는다 */
const LONELY_MS = 4000
/** 금을 줘도 이만큼 아무도 집지 않으면 닿지 못하는 무리다 */
const IDLE_MS = 12_000
/** 마지막 금괴의 답이 땅에 떨어질 때까지 */
const SETTLE_MS = 2000
const GLEAN_RANGE = 24
const ORE = 'nether_gold_ore'
/** 네더의 용암 바다는 y 31까지 찬다. 그보다 밑의 광석을 캐러 들어가면 터진 벽으로 바다가 쏟아진다 */
const ABOVE_SEA = 34

const gold = (ctx: Ctx) => count(ctx.bot, 'gold_ingot') + Math.floor(count(ctx.bot, 'gold_nugget') / 9) + 9 * count(ctx.bot, 'gold_block')
const baby = (e: Entity) => meta(e, 16) === true || meta(e, 17) === true
const piglins = ({ bot, memory }: Ctx, range = PIGLIN_RANGE) => Object.values(bot.entities)
  .filter((e) => e.name === 'piglin' && e.isValid && !baby(e) && !memory.banned(`piglin${e.id}`) && (range === PIGLIN_RANGE ? Math.hypot(e.position.x - bot.entity.position.x, e.position.z - bot.entity.position.z) : e.position.distanceTo(bot.entity.position)) < range)
  .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))

const hoglins = (bot: Ctx['bot']) => Object.values(bot.entities).filter((e) => e.name === 'hoglin' && e.isValid && !baby(e))

const SPENT = 3
let spending = false

/** 금광석을 캐 금괴를 만들고, 피글린에게 던져 진주와 실과 흑요석을 받는다. */
export async function barter(ctx: Ctx) {
  const { bot, log } = ctx
  const short = PEARLS - pearlCount(snapshot(bot))
  const want = Math.min(MAX_GOLD, Math.max(MIN_GOLD, Math.ceil((short / PEARLS_PER_INGOT) * 1.1))) + (gilded(bot) ? 0 : BOOTS)
  if (count(bot, 'gold_block')) await melt(ctx)
  if (gilded(bot) && !truced() && isEnclosed(bot)) await coolOff(ctx)
  if (!threats(bot).length) await glean(ctx)
  // 이미 거래를 시작했으면 금이 떨어질 때까지 한다
  // 한 번 다 모았으면 거의 쓸 때까지는 무리를 찾아간다. 한두 개 모자란다고 피글린 곁에서 광석을 캐다 맞아 죽었다
  if (gold(ctx) >= want) spending = true
  else if (gilded(bot) && !spending && await raidVault(ctx)) return
  else if (gold(ctx) < SPENT) spending = false
  const trading = gilded(bot) && count(bot, 'gold_ingot') > 0 && (spending || (gold(ctx) >= want / 2 && piglins(ctx, 24).length > 0))
  // 금 없이 눈에 띄면 떼로 덤비므로, 부츠 몫이 모이는 대로 먼저 신는다
  if (!gilded(bot) && gold(ctx) >= BOOTS && !threats(bot).length) await attempt(mint(ctx))
  if (!trading && gold(ctx) < want) return mineGold(ctx, want)
  // 작업대를 잃고 나무도 없으면 금괴를 만들지 못한다. 숲의 줄기부터 캔다
  if ((count(bot, 'gold_nugget') >= 9 || !gilded(bot)) && !count(bot, 'crafting_table') && !bot.findBlock({ matching: bot.registry.blocksByName.crafting_table.id, maxDistance: 4 }) && woodUnits(snapshot(bot)) < 5) {
    await stockStems(ctx, true)
    if (woodUnits(snapshot(bot)) < 5) {
      const stem = findBlocks(ctx, STEMS, SIGHT, undefined, 1)[0]
      if (stem && level(stem, bot.entity.position) < 30) { await attempt(routeTo(ctx, stem)); await stockStems(ctx, true) }
      else await travel(ctx, stem ?? homeland(ctx), STEMS, true)
      return
    }
  }
  await dropJunk(ctx, 6)
  await mint(ctx)
  if (!gilded(bot)) throw new SkillFailed('금 부츠를 신지 못함')
  // 금을 신기 전에 나를 보고 화난 놈은 30초가 지나야 가라앉는다
  if (!truced()) { ctx.progress(); await ctx.sleep(1000); return }
  const near = piglins(ctx)
  if (!near.length) return seekHome(ctx) // 걷다 보면 온다. 굴 밖의 무리는 64칸 안에 들어와야 보인다
  log.event('barter', { piglins: near.length, gold: count(bot, 'gold_ingot') }, `피글린 ${near.length}마리, 금괴 ${count(bot, 'gold_ingot')}개`)
  await approach(ctx, flock(near, bot.entity.position, () => hoglins(bot))[0])
  await trade(ctx)
  await glean(ctx)
}

/** 피글린은 진홍빛 숲에 떼로 산다. 아무 데로나 파 나가면 몇백 칸을 가도 못 만난다 */
const homes: Vec3[] = [], visited: Vec3[] = []
const HOME_RANGE = 28
const level = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.z - b.z)
function homeland(ctx: Ctx): Vec3 | undefined {
  const here = ctx.bot.entity.position
  const fresh = (p: Vec3) => !visited.some((v) => level(v, p) < HOME_RANGE)
  const near = homes.find((p) => level(p, here) < ROUTE_NEAR)
  if (near && fresh(near)) visited.push(near)
  for (const p of findBlocks(ctx, ['crimson_nylium'], SIGHT, undefined, 200)) if (!homes.some((h) => level(h, p) < HOME_RANGE)) homes.push(p)
  for (const e of piglins(ctx)) if (!homes.some((h) => level(h, e.position) < HOME_RANGE)) homes.push(e.position.floored())
  const nearest = (all: Vec3[]) => all.filter((p) => fresh(p) && level(p, here) >= ROUTE_NEAR).sort((a, b) => level(a, here) - level(b, here))[0]
  // 시드를 알면 보루 자리도 안다. 1.16.1의 보루에는 금을 보고도 덤비는 난폭한 피글린이 없다
  return nearest(homes) ?? (ctx.config.seed === null ? undefined : nearest(netherSpots(ctx.config.seed, here).bastions.map((s) => new Vec3(s.x + 8, 117, s.z + 8))))
}
const ROUTE_NEAR = 24
const STEMS = ['crimson_stem', 'warped_stem']
async function seekHome(ctx: Ctx) {
  const home = homeland(ctx)
  if (!home) return travel(ctx)
  ctx.log.event('homeland', { pos: home }, `피글린이 사는 진홍빛 숲으로 감 @ ${home} (${Math.round(level(home, ctx.bot.entity.position))}칸)`)
  const from = ctx.bot.entity.position.clone()
  await travel(ctx, home)
  // 더 다가가지 못했으면 거기는 그만 간다
  if (level(home, ctx.bot.entity.position) < 40 || level(from, ctx.bot.entity.position) < 8) visited.push(home)
}

async function mineGold(ctx: Ctx, want: number) {
  const { bot, memory, log } = ctx
  homeland(ctx)
  await stockUp(ctx)
  await stockPicks(ctx) // 금을 찾아 오래 돌아다니면 나무부터 떨어진다. 숲에 있을 때 줄기를 캐 둔다
  const watchers = piglins(ctx, 40)
  const ore = findBlocks(ctx, [ORE], ORE_RANGE, (p) => p.y >= ABOVE_SEA && !memory.banned(p) && !touchesLava(bot, p) && !watchers.some((e) => e.position.distanceTo(p) < WITNESS), 64)[0]
  if (!ore) { const home = homeland(ctx); return home ? travel(ctx, home, [ORE], true) : travel(ctx, undefined, [ORE]) }
  const before = gold(ctx)
  const reached = await attempt(routeTo(ctx, besides(ctx, ore)))
  // 금을 캐면 열여섯 칸 안의 피글린은 벽 너머에서도, 금 부츠를 신었어도 덤빈다. 가는 사이 다가왔으면 다른 광석부터 캔다
  if (reached && piglinWithin(bot, 18)) { memory.ban(ore, 45_000); return }
  if (!reached || !(await mineVein(ctx, ore, () => piglinWithin(bot, 18)))) { memory.ban(ore, 10 * 60_000); return }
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

/** 여럿이 한꺼번에 받으면 금이 그만큼 빨리 바뀐다. 한 마리가 금 하나를 6초씩 들여다보므로, 조금 멀어도 떼를 찾아간다 */
const COMPANY = 7, COMPANY_WORTH = 5, COMPANY_MAX = 5
const BEAST = 8
function flock(all: Entity[], from: Vec3, herd: () => Entity[] = () => []): Entity[] {
  const beasts = all.length ? herd() : []
  // 호글린 떼 한가운데로 들어갔다가 여섯 마리에게 받혀 2초 만에 죽었다
  const cost = (e: Entity) => e.position.distanceTo(from) + BEAST * beasts.filter((h) => h.position.distanceTo(e.position) < 12).length - COMPANY_WORTH * Math.min(COMPANY_MAX, all.filter((o) => o !== e && Math.abs(o.position.y - e.position.y) < 3 && o.position.distanceTo(e.position) < COMPANY).length)
  return all.map((e) => [cost(e), e] as const).sort((a, b) => a[0] - b[0]).map(([, e]) => e)
}

/** 피글린은 쉬지 않고 돌아다니므로, 멀면 길을 내어 가고 가까우면 지금 있는 자리로 조금씩 따라붙는다 */
async function approach(ctx: Ctx, first: Entity) {
  const { bot, memory } = ctx
  let target = first
  for (let fails = 0; fails < 3;) {
    ctx.check(); ctx.progress()
    target = flock(piglins(ctx, CHASE_RANGE), bot.entity.position, () => hoglins(bot))[0] ?? target
    if (!target.isValid) return
    const d = target.position.distanceTo(bot.entity.position)
    if (d < GIVE_RANGE && visible(bot, target)) return
    const at = target.position.floored()
    if (d < CHASE_RANGE && await attempt(goNear(ctx, at, 2, 4000))) continue
    fails++
    if (await attempt(routeTo(ctx, at, undefined, 2))) continue
    memory.ban(`piglin${target.id}`, 60_000)
    return
  }
}

/** 금을 왼손에 들고 들여다보는 중인가 */
const admiring = (e: Entity) => (e.equipment ?? []).some((i) => i?.name === 'gold_ingot')

/** 땅에 떨어진 대가. 진주부터, 가까운 것부터 */
const loot = ({ bot, memory }: Ctx, range: number) => Object.values(bot.entities)
  .filter((e) => e.name === 'item' && e.isValid && WANTED.test(dropName(e) ?? '') && !memory.banned(`loot${e.id}`) && e.position.distanceTo(bot.entity.position) < range && !isLava(at(bot, e.position.floored())))
  .sort((a, b) => Number(dropName(b) === 'ender_pearl') - Number(dropName(a) === 'ender_pearl') || a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))
/** 줍지 못하고 남은 대가를 길을 내서라도 챙긴다. 금 서른 개에 한 번 나오는 진주를 몇 칸 옆에 두고 떠나곤 했다 */
async function glean(ctx: Ctx) {
  const { bot, memory } = ctx
  for (let n = 0; n < 8; n++) {
    const drop = loot(ctx, GLEAN_RANGE)[0]
    if (!drop) return
    ctx.progress()
    const p = drop.position.floored()
    if (!(await attempt(goNear(ctx, p, 0, 4000)))) await attempt(routeTo(ctx, p, undefined, 1))
    await ctx.sleep(300)
    if (bot.entities[drop.id]) memory.ban(`loot${drop.id}`, 60_000)
  }
}

async function trade(ctx: Ctx) {
  const { bot, memory, log } = ctx
  const pearls = () => count(bot, 'ender_pearl')
  const start = { pearls: pearls(), gold: count(bot, 'gold_ingot'), at: Date.now() }
  const near = () => piglins(ctx, 9).filter((e) => visible(bot, e))
  const floor = () => Object.values(bot.entities).filter((e) => e.name === 'item' && e.isValid && dropName(e) === 'gold_ingot' && e.position.distanceTo(bot.entity.position) < 12)
  // 턱 아래로 굴러가 아무도 줍지 못하는 금괴는 준 것이 아니다
  const lying = (crowd: Entity[]) => floor().filter((e) => crowd.some((m) => Math.abs(m.position.y - e.position.y) < 1.6 && m.position.distanceTo(e.position) < 5)).length
  // 다 들여다본 피글린이 곧바로 다음 것을 집도록 한 마리에 하나씩 바닥에 미리 깔아 둔다
  const give = async (crowd: Entity[]) => {
    const to = crowd.find((e) => !admiring(e)) ?? crowd[0]
    await bot.lookAt(to.position.offset(0, 0.4, 0), true)
    await attempt(ctx.guard(bot.toss(find(bot, 'gold_ingot')!.type, null, 1), 3000, '금괴 던지기'))
  }
  let lonely = Date.now(), busy = Date.now(), lastGive = Date.now()
  try {
    while (pearlCount(snapshot(bot)) < PEARLS) {
      ctx.check(); ctx.progress()
      const crowd = near(), left = lying(crowd)
      // 받은 자갈과 벽돌로 가방이 차면 정작 진주를 줍지 못한다
      if (bot.inventory.emptySlotCount() < 3) { const to = crowd[0] ?? bot.entity; await bot.look(Math.atan2(to.position.x - bot.entity.position.x, to.position.z - bot.entity.position.z), 0, true); await dropJunk(ctx, 5) }
      // 금을 집어 든 놈이 모퉁이로 돌아가도 대가는 곧 떨어진다. 그때 떠나면 진주를 두고 간다
      if (crowd.length || piglins(ctx, 14).some(admiring)) lonely = Date.now()
      if (piglins(ctx, 14).some(admiring)) busy = Date.now()
      // 눈앞에 있어도 벽이나 턱에 막혀 금을 집지 못하는 무리가 있다
      if (crowd.length && Date.now() - busy > IDLE_MS) { for (const e of crowd) memory.ban(`piglin${e.id}`, 45_000); return }
      if (Date.now() - lonely > LONELY_MS) break
      if (!count(bot, 'gold_ingot') && Date.now() - busy > SETTLE_MS) break
      // 먼 데로 던지면 주우러 걸어오느라 몇 초씩 놀린다. 팔이 닿을 만큼 다가가서 준다
      const loose = piglins(ctx, CHASE_RANGE)
      if (!crowd.some(admiring) && !left && loose[0] && (loose[0].position.distanceTo(bot.entity.position) > GIVE_RANGE || !visible(bot, loose[0])) && count(bot, 'gold_ingot')) await approach(ctx, loose[0])
      // 금을 던지는 데만 매달리면 진주가 옆에서 굴러다니다 시야를 벗어난다
      if (loot(ctx, 9).some((e) => dropName(e) === 'ender_pearl') && !threats(bot).length) await glean(ctx)
      if (crowd.length && left < crowd.length && count(bot, 'gold_ingot') && Date.now() - lastGive > 400) { await give(crowd); lastGive = Date.now() }
      else if (!threats(bot).length) await attempt(pickup(ctx, 9, (n) => WANTED.test(n), 2000))
      await ctx.sleep(150)
    }
    // 아무도 집지 않은 금은 도로 챙긴다
    if (floor().length && !threats(bot).length) await attempt(pickup(ctx, 9, (n) => n === 'gold_ingot', 4000))
  } finally {
    const spent = start.gold - count(bot, 'gold_ingot')
    log.event('barter', { spent, pearls: pearls() - start.pearls, string: count(bot, 'string'), obsidian: count(bot, 'obsidian') },
      `금괴 ${spent}개로 진주 ${pearls() - start.pearls}개 (${Math.round((Date.now() - start.at) / 1000)}초), 실 ${count(bot, 'string')}, 흑요석 ${count(bot, 'obsidian')}`)
  }
}
const WANTED = /^(ender_pearl|string|obsidian)$/
