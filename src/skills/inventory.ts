import type { Item } from 'prismarine-item'
import type { Block } from 'prismarine-block'
import type { Bot } from 'mineflayer'
import { gatherStacks } from './clicks.ts'
import { attempt, type Ctx } from '../core/context.ts'
import { ARMOR_PIECES, armorTier, COOKABLE, COOKED, FILLER_BLOCKS, isUseful, JUNK_KEEP, STONE_MATERIALS, toolTier } from '../core/items.ts'
import { BEDS, BLAZE_RODS, PEARLS, rodCount, type Route, type Snapshot } from '../core/planner.ts'
import { isCatching } from './landing.ts'
import { dimensionOf, isNight, piglinWithin } from './world.ts'

const ARMOR_SLOT = { helmet: ['head', 5], chestplate: ['torso', 6], leggings: ['legs', 7], boots: ['feet', 8] } as const
const OFFHAND = 45

export const count = (bot: Bot, match: string | ((n: string) => boolean)) =>
  bot.inventory.items().reduce((n, i) => n + ((typeof match === 'string' ? i.name === match : match(i.name)) ? i.count : 0), 0)
export const find = (bot: Bot, match: string | ((n: string) => boolean)) =>
  bot.inventory.items().find((i) => (typeof match === 'string' ? i.name === match : match(i.name)))
export const fillerCount = (bot: Bot) => count(bot, (n) => FILLER_BLOCKS.includes(n))

/** 도구가 이만큼 닳으면 없는 것으로 친다 */
export const WORN_OUT = 5
export function usesLeft(item: Item): number {
  return item.maxDurability ? item.maxDurability - (item.durabilityUsed ?? 0) : Infinity
}

const routes = new WeakMap<Bot, Route>()
export const setRoute = (bot: Bot, route: Route) => { routes.set(bot, route) }

/** 수정 열 개를 다 쏠 만큼 성한 활만 활로 친다. 스켈레톤이 떨어뜨린 것은 한두 발에 부서지기도 한다 */
const BOW_USES = 14
export const bestBow = (bot: Bot) => bot.inventory.items().filter((i) => i.name === 'bow').sort((a, b) => usesLeft(b) - usesLeft(a))[0] as Item | undefined
export const hasBow = (bot: Bot) => { const b = bestBow(bot); return !!b && usesLeft(b) >= BOW_USES }

/** 1.16.2부터는 진주가 반의반도 나오지 않는다 */
export const paysPearls = (bot: Bot) => bot.registry.version['>=']('1.16') && !bot.registry.version['>=']('1.16.2')
export function snapshot(bot: Bot): Snapshot {
  const s: Snapshot = { items: {}, tools: [], worn: [], route: routes.get(bot), dimension: dimensionOf(bot), night: isNight(bot), barter: paysPearls(bot) }
  bot.inventory.slots.forEach((item, slot) => {
    if (!item || slot < 5 || (item.name === 'bow' && usesLeft(item) < BOW_USES)) return
    s.items[item.name] = (s.items[item.name] ?? 0) + item.count
    if (item.maxDurability && usesLeft(item) > WORN_OUT) s.tools.push(item.name)
    if (slot <= 8 || slot === OFFHAND) s.worn.push(item.name)
  })
  return s
}

/** 늦게 열린 화로 창이 남아 있으면 칸 번호가 어긋나 아무것도 쥐지도 먹지도 못한 채 그 자리에 멈춘다 */
export function closeStray(bot: Bot) {
  if (bot.currentWindow) bot.closeWindow(bot.currentWindow)
}

export async function equip(ctx: Ctx, item: Item, dest: 'hand' | 'off-hand' | 'head' | 'torso' | 'legs' | 'feet' = 'hand') {
  while (dest === 'hand' && isCatching(ctx.bot)) await ctx.sleep(50)
  closeStray(ctx.bot)
  if (dest === 'hand' && ctx.bot.heldItem?.slot === item.slot) return
  await ctx.guard(ctx.bot.equip(item, dest), 3000, `${item.name} 장착`)
}

/** 최상위 갑옷과 방패를 자동 장착한다. */
export async function equipBestGear(ctx: Ctx) {
  const { bot } = ctx
  for (const piece of ARMOR_PIECES) {
    const [dest, slot] = ARMOR_SLOT[piece]
    const worn = bot.inventory.slots[slot]
    if (worn?.name.startsWith('golden_') && dimensionOf(bot) === 'the_nether') continue // 금을 벗으면 피글린이 덤빈다
    const best = bot.inventory.items().filter((i) => armorTier(i.name, piece) >= 0)
      .sort((a, b) => armorTier(b.name, piece) - armorTier(a.name, piece))[0]
    if (best && armorTier(best.name, piece) > (worn ? armorTier(worn.name, piece) : -1)) await attempt(equip(ctx, best, dest))
  }
  const shield = find(bot, 'shield')
  if (shield && bot.inventory.slots[OFFHAND]?.name !== 'shield') await attempt(equip(ctx, shield, 'off-hand'))
}
export const hasShield = (bot: Bot) => bot.inventory.slots[OFFHAND]?.name === 'shield'

export function bestWeapon(bot: Bot): Item | undefined {
  const score = (n: string) => Math.max(toolTier(n, 'sword') * 2 + 2, toolTier(n, 'axe') * 2 + 1)
  return bot.inventory.items().filter((i) => score(i.name) > 0).sort((a, b) => score(b.name) - score(a.name))[0]
}
const bestAxe = (bot: Bot) => ['diamond_axe', 'iron_axe', 'stone_axe', 'wooden_axe'].map((n) => find(bot, n)).find(Boolean)
export async function equipWeapon(ctx: Ctx) {
  // 검은 옆에 선 것까지 휩쓸어 벤다. 얌전한 피글린이 함께 맞으면 온 무리가 덤비므로 그 곁에서는 도끼로 친다
  const w = (piglinWithin(ctx.bot, 5) ? bestAxe(ctx.bot) : undefined) ?? bestWeapon(ctx.bot)
  if (w) await equip(ctx, w)
}

/** 가장 빨리 캐는 도구. 속도가 같으면 내구도가 적게 남은 것부터 소모한다. */
export async function equipToolFor(ctx: Ctx, block: Block) {
  const { bot } = ctx
  const time = (i: Item | null) => block.digTime(i?.type ?? null, false, false, false, [], bot.entity.effects)
  const harvests = (i: Item | null) => block.canHarvest(i?.type ?? null)
  const candidates: (Item | null)[] = [null, ...bot.inventory.items().filter((i) => i.maxDurability)]
  candidates.sort((a, b) => Number(harvests(b)) - Number(harvests(a)) || time(a) - time(b) ||
    (a ? usesLeft(a) : 0) - (b ? usesLeft(b) : 0))
  // 다이아를 캘 철 곡괭이는 하나뿐이므로, 돌 곡괭이로 되는 블록에는 쓰지 않는다
  const stone = candidates.find((i) => i?.name === 'stone_pickaxe' && usesLeft(i) > WORN_OUT && harvests(i))
  // 네더에서는 더 캘 다이아가 없다. 거기서도 아끼면 돌 곡괭이를 만드느라 나무와 돌이 바닥난다
  const best = candidates[0]?.name === 'iron_pickaxe' && stone && dimensionOf(bot) !== 'the_nether' ? stone : candidates[0]
  if (best) await equip(ctx, best)
  else if (bot.heldItem?.maxDurability) {
    const filler = find(bot, (n) => FILLER_BLOCKS.includes(n))
    if (filler) await equip(ctx, filler) // 흙을 캘 때 도구 내구도를 아낀다
  }
}

/** 더 좋은 것을 입었거나 들고 있어서 쓸 일이 없는 장비 */
function outclassed(bot: Bot): Item[] {
  const items = bot.inventory.items()
  return items.filter((i) => {
    // 닳은 돌 곡괭이가 쌓이면 가방이 차서 제작한 것도, 회수하는 작업대도 들어올 자리가 없다
    if (i.name === 'stone_pickaxe' && usesLeft(i) <= WORN_OUT) return true
    for (const piece of ARMOR_PIECES) {
      const worn = bot.inventory.slots[ARMOR_SLOT[piece][1]]
      if (worn && armorTier(i.name, piece) >= 0 && armorTier(i.name, piece) <= armorTier(worn.name, piece)) return true
    }
    const kind = /^wooden_(\w+)$/.exec(i.name)?.[1] as 'pickaxe' | undefined
    return !!kind && toolTier(i.name, kind) >= 0 && items.some((o) => toolTier(o.name, kind) > toolTier(i.name, kind))
  })
}

/** 쓸 수는 있지만 더 나은 것이 충분해서 없어도 되는 것 */
function surplus(bot: Bot): Item[] {
  const items = bot.inventory.items()
  const beds = items.filter((i) => i.name.endsWith('_bed')).length
  const cooked = count(bot, (n) => COOKED.includes(n))
  const betterSword = items.some((i) => /^(iron|diamond)_sword$/.test(i.name))
  return items.filter((i) =>
    (i.name === 'stone_sword' && (betterSword || items.some((o) => o !== i && o.name === i.name && (usesLeft(o) > usesLeft(i) || (usesLeft(o) === usesLeft(i) && o.slot < i.slot))))) ||
    (i.name.endsWith('_wool') && beds >= BEDS) ||
    (i.name in COOKABLE && cooked >= ENOUGH_COOKED))
}
const ENOUGH_COOKED = 6

const SPENT = ['gold_nugget', 'gold_ingot', 'raw_gold', 'golden_sword', 'golden_boots', 'golden_helmet', 'blackstone', 'netherrack', 'flint_and_steel', 'lava_bucket']
/** 빈 칸이 부족하면 잡동사니를 버린다. */
const FILLER_STACKS = 3, LAST_FILLER_STACKS = 1
export async function dropJunk(ctx: Ctx, minFree = 4) {
  const { bot } = ctx
  if (bot.inventory.emptySlotCount() >= minFree) return
  if (!bot.currentWindow) await attempt(ctx.guard(gatherStacks(bot), 6000, '가방 정리'))
  if (bot.inventory.emptySlotCount() >= minFree) return
  for (const item of outclassed(bot)) await attempt(ctx.guard(bot.tossStack(item), 5000, `${item.name} 버리기`))
  for (const [name, keep] of Object.entries(JUNK_KEEP)) {
    const extra = count(bot, name) - keep
    const item = find(bot, name)
    if (extra > 0 && item) await attempt(ctx.guard(bot.toss(item.type, null, extra), 5000, `${name} 버리기`))
    if (bot.inventory.emptySlotCount() >= minFree + 4) return
  }
  // 막대와 진주를 다 모았으면 다시 네더에 갈 일이 없다. 네더에서만 쓰던 것부터 비운다
  if (dimensionOf(bot) !== 'the_nether' && (count(bot, 'ender_eye') > 0 || (count(bot, 'ender_pearl') >= PEARLS && rodCount(snapshot(bot)) >= BLAZE_RODS - 0.5))) {
    for (const name of SPENT) for (const item of bot.inventory.items().filter((i) => i.name === name)) {
      if (bot.inventory.emptySlotCount() >= minFree + 2) return
      await attempt(ctx.guard(bot.tossStack(item), 5000, `${name} 버리기`))
    }
  }
  // 가방이 꽉 차면 제작도 줍기도 안 된다. 이름을 미리 적어 두지 못한 잡동사니는 쓸 데가 정해진 것만 남기고 버린다
  for (const item of bot.inventory.items().filter((i) => !isUseful(i.name))) {
    await attempt(ctx.guard(bot.tossStack(item), 5000, `${item.name} 버리기`))
    if (bot.inventory.emptySlotCount() >= minFree + 4) return
  }
  // 그래도 모자라면 쌓을 블록을 작은 묶음부터 버린다
  // 쓸모는 있지만 이미 넉넉한 것을 먼저 버린다
  for (const item of surplus(bot)) {
    if (bot.inventory.emptySlotCount() >= minFree) return
    await attempt(ctx.guard(bot.tossStack(item), 5000, `${item.name} 버리기`))
  }
  // 네더에는 곡괭이를 만들 돌이 거의 없다. 들고 간 돌을 작은 묶음이라고 버리면 나중에 맨손으로 네더랙을 파게 된다
  const stones = bot.inventory.items().filter((i) => STONE_MATERIALS.includes(i.name)).sort((a, b) => b.count - a.count).slice(0, 2)
  const fillers = bot.inventory.items().filter((i) => FILLER_BLOCKS.includes(i.name) && !stones.includes(i)).sort((a, b) => a.count - b.count)
  // 빈칸이 하나도 없으면 만든 것을 꺼내지 못해 하던 일을 헛돈다. 그때는 두 묶음까지 줄인다
  for (const keep of [FILLER_STACKS, LAST_FILLER_STACKS]) for (const item of fillers.slice(0, -keep)) {
    if (bot.inventory.emptySlotCount() >= (keep === FILLER_STACKS ? minFree : 2)) break
    if (bot.inventory.slots[item.slot] === item) await attempt(ctx.guard(bot.tossStack(item), 5000, `${item.name} 버리기`))
  }
}
