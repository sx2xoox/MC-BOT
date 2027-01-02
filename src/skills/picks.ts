import type { Bot } from 'mineflayer'
import { attempt, type Ctx } from '../core/context.ts'
import { stoneCount, woodUnits } from '../core/planner.ts'
import { craft, reclaimStations } from './craft.ts'
import { count, dropJunk, find, snapshot, usesLeft, WORN_OUT } from './inventory.ts'
import { collect, findBlocks } from './gather.ts'
import { plankFuel, smelt } from './smelt.ts'
import { tunnelTo } from './tunnel.ts'
import { dimensionOf, openings } from './world.ts'

/** 바위를 헤쳐 갈 곡괭이가 남아 있는가. 네더에서는 아껴 둘 데가 없으니 철·다이아 곡괭이도 친다 */
export const hasPick = (bot: Bot) => bot.inventory.items().some((i) => /^(stone|iron|diamond)_pickaxe$/.test(i.name) && usesLeft(i) > WORN_OUT)

/** 쓸 만한 검이 남아 있는가. 검이 닳아 없어지면 맨손이나 다름없어 엔더맨 하나에 마흔 번을 때려야 한다 */
export const hasBlade = (bot: Bot) => bot.inventory.items().some((i) => /^(stone|iron|diamond)_sword$/.test(i.name) && usesLeft(i) > WORN_OUT)

/** 네더에서 검이 떨어졌으면 그 자리에서 새로 만든다 */
export async function stockBlades(ctx: Ctx) {
  const { bot } = ctx
  if (hasBlade(bot) || Date.now() < bladesRetryAt) return
  bladesRetryAt = Date.now() + 20_000
  if (count(bot, 'diamond') >= 2 && await attempt(craft(ctx, 'diamond_sword'))) return reclaimStations(ctx)
  if (count(bot, 'iron_ingot') >= 2 && await attempt(craft(ctx, 'iron_sword'))) return reclaimStations(ctx)
  for (let i = 0; i < 2; i++) if (!(await attempt(craft(ctx, 'stone_sword')))) break
  await reclaimStations(ctx)
}
let bladesRetryAt = 0

export async function stockPicks(ctx: Ctx) {
  const { bot } = ctx
  // 네더 허공에서 작업대를 펴면 떨어뜨린다
  if ((dimensionOf(bot) === 'the_nether' && openings(bot).length >= 6) || Date.now() < picksRetryAt - (hasPick(bot) ? 0 : 50_000)) return
  await dropJunk(ctx)
  await stockStems(ctx)
  await stockBlades(ctx)
  const s = snapshot(bot)
  // 네더에서는 돌을 디딤돌로 다 쓰고 나서야 곡괭이가 부러진다. 돌이 있을 때 미리 하나 더 만들어 둔다
  const spare = dimensionOf(bot) !== 'the_nether' || stoneCount(s) < 3 || bot.inventory.items().some((i) => i.name === 'stone_pickaxe' && usesLeft(i) > WORN_OUT)
  if (hasPick(bot) && spare) return
  const n = Math.min(hasPick(bot) && dimensionOf(bot) === 'the_nether' ? 1 : 3, Math.floor(stoneCount(s) / 3), woodUnits(s) - (s.items.crafting_table ? 0 : 4))
  if (n <= 0 && !hasPick(bot) && count(bot, 'iron_ingot') + count(bot, 'raw_iron') >= 3) {
    picksRetryAt = Date.now() + 60_000
    const made = await attempt((async () => {
      const short = 3 - count(bot, 'iron_ingot')
      // 석탄이 없어도 나무를 때면 된다
      if (short > 0) await smelt(ctx, 'raw_iron', short, count(bot, (n) => n === 'coal' || n === 'charcoal') ? undefined : await plankFuel(ctx, short))
      await craft(ctx, 'iron_pickaxe')
    })())
    await reclaimStations(ctx)
    if (made) return
  }
  if (n <= 0 && !hasPick(bot)) return lastResort(ctx)
  if (n <= 0) return
  picksRetryAt = Date.now() + 60_000
  // 다이아 곡괭이 하나가 돌 곡괭이 열두 개만큼 간다
  if (count(bot, 'diamond') >= 3 && await attempt(craft(ctx, 'diamond_pickaxe'))) { await reclaimStations(ctx); return }
  for (let i = 0; i < n; i++) if (!(await attempt(craft(ctx, 'stone_pickaxe')))) break
  await reclaimStations(ctx)
}
let picksRetryAt = 0

/** 돌도 철도 없으면 맨손으로 네더랙을 파는 셈이라 열 배 느리다. 나무 곡괭이로 곁의 흑암을 캐 돌 곡괭이를 만든다 */
async function lastResort(ctx: Ctx) {
  const { bot } = ctx
  picksRetryAt = Date.now() + 30_000
  // 나무까지 떨어졌으면 맨손으로 남은 길을 다 파는 것보다 숲에 들렀다 가는 편이 훨씬 빠르다
  if (dimensionOf(bot) === 'the_nether' && woodUnits(snapshot(bot)) < 9) {
    const stem = findBlocks(ctx, ['warped_stem', 'crimson_stem'], 80, undefined, 2000)[0]
    if (stem && await attempt(tunnelTo(ctx, stem, 2, { maxSteps: 120 }))) { stemsRetryAt = 0; await stockStems(ctx) }
  }
  // 나무 곡괭이도 맨손보다 일곱 배 빠르다. 서른 칸이면 닳으므로 둘씩 만든다
  const wooden = () => bot.inventory.items().filter((i) => i.name === 'wooden_pickaxe' && usesLeft(i) > WORN_OUT).length
  if (!wooden()) { for (let i = 0; i < 2; i++) if (!(await attempt(craft(ctx, 'wooden_pickaxe')))) break; await reclaimStations(ctx) }
  if (wooden()) picksRetryAt = Date.now() + 8000
  if (!find(bot, 'wooden_pickaxe')) return
  for (let i = 0; i < 6 && stoneCount(snapshot(bot)) < 6; i++) {
    const rock = findBlocks(ctx, ['blackstone', 'cobblestone', 'stone', 'deepslate'], 24)[0]
    if (!rock || !(await attempt(collect(ctx, rock)))) break
  }
  if (stoneCount(snapshot(bot)) >= 3) picksRetryAt = 0
}

/** 물속에서는 다섯 배 느려서, 삽 없이는 자갈 한 칸도 한 숨에 못 캔다 */
export async function stockShovel(ctx: Ctx) {
  const { bot } = ctx
  if (find(bot, (n) => n.endsWith('_shovel')) || !stoneCount(snapshot(bot)) || Date.now() < shovelRetryAt) return
  shovelRetryAt = Date.now() + 60_000
  await attempt(craft(ctx, 'stone_shovel'))
  await reclaimStations(ctx)
}
let shovelRetryAt = 0

/** 네더에서 나무가 떨어져 가면 숲의 줄기를 몇 개 캔다. 자루가 없으면 바위가 아무리 많아도 곡괭이도 검도 못 만든다 */
/** 굴로 150칸을 갈 때마다 돌 곡괭이 셋이 든다 */
const STEMS = 8, STEMS_BELOW = 16
export async function stockStems(ctx: Ctx, now = false) {
  const { bot } = ctx
  if (dimensionOf(bot) !== 'the_nether' || woodUnits(snapshot(bot)) >= STEMS_BELOW || (!now && Date.now() < stemsRetryAt)) return
  for (let i = 0; i < STEMS; i++) {
    const stem = findBlocks(ctx, ['warped_stem', 'crimson_stem'], 32, (p) => p.y <= bot.entity.position.y + 3 && !ctx.memory.dangerous(p))[0]
    if (!stem || !(await attempt(collect(ctx, stem)))) break
  }
  stemsRetryAt = Date.now() + 60_000
}
let stemsRetryAt = 0
