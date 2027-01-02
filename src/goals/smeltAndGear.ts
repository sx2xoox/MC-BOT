import { attempt, type Ctx } from '../core/context.ts'
import { COOKABLE } from '../core/items.ts'
import { canBurnPlanks, coalCount, missingGear, urgentIron } from '../core/planner.ts'
import { craft, reclaimStations } from '../skills/craft.ts'
import { count, equipBestGear, snapshot } from '../skills/inventory.ts'
import { bunker } from '../skills/shelter.ts'
import { plankFuel, smelt, smeltTogether } from '../skills/smelt.ts'

/** 이만큼 모일 때마다 중간 제작을 한다 (방패 1 + 흉갑 8) */
export const BATCH_IRON = 9

/** 제련 → 방패·검·갑옷·곡괭이 순으로 제작·장착. 무방비 시간이 길어 먼저 몸을 숨긴다. */
export async function smeltAndGear(ctx: Ctx) {
  const { bot } = ctx
  if (missingGear(snapshot(bot)).length) await attempt(bunker(ctx))
  // 사냥해 온 고기도 이때 같이 굽는다
  const raw = () => ['raw_iron', ...Object.keys(COOKABLE)].filter((n) => count(bot, n) > 0)
  const amount = () => raw().reduce((n, name) => n + count(bot, name), 0)
  if (raw().length && coalCount(snapshot(bot)) >= raw().length) await smeltTogether(ctx, raw())
  if (amount() && canBurnPlanks(snapshot(bot), amount())) await smeltTogether(ctx, raw(), await plankFuel(ctx, amount()))
  else if (count(bot, 'raw_iron') && canBurnPlanks(snapshot(bot), count(bot, 'raw_iron'))) await smelt(ctx, 'raw_iron', 64, await plankFuel(ctx, count(bot, 'raw_iron')))
  else {
    const s = snapshot(bot), n = urgentIron(s)
    if (s.route === 'speedrun' && n && !coalCount(s) && canBurnPlanks(s, n)) await smelt(ctx, 'raw_iron', n, await plankFuel(ctx, n))
  }
  for (const { item, iron } of missingGear(snapshot(bot))) {
    if (count(bot, 'iron_ingot') < iron) continue
    await craft(ctx, item)
    await equipBestGear(ctx)
  }
  await equipBestGear(ctx)
  await reclaimStations(ctx)
}
