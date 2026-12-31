import { attempt, type Ctx } from '../core/context.ts'
import { canBurnPlanks, coalCount, missingGear } from '../core/planner.ts'
import { craft, reclaimStations } from '../skills/craft.ts'
import { count, equipBestGear, snapshot } from '../skills/inventory.ts'
import { bunker } from '../skills/shelter.ts'
import { plankFuel, smelt } from '../skills/smelt.ts'

/** 이만큼 모일 때마다 중간 제작을 한다 (방패 1 + 흉갑 8) */
export const BATCH_IRON = 9

/** 제련 → 방패·검·갑옷·곡괭이 순으로 제작·장착. 무방비 시간이 길어 먼저 몸을 숨긴다. */
export async function smeltAndGear(ctx: Ctx) {
  const { bot } = ctx
  if (missingGear(snapshot(bot)).length) await attempt(bunker(ctx))
  if (count(bot, 'raw_iron') && coalCount(snapshot(bot))) await smelt(ctx, 'raw_iron')
  const left = count(bot, 'raw_iron')
  if (left && canBurnPlanks(snapshot(bot), left)) await smelt(ctx, 'raw_iron', left, await plankFuel(ctx, left))
  for (const { item, iron } of missingGear(snapshot(bot))) {
    if (count(bot, 'iron_ingot') < iron) continue
    await craft(ctx, item)
    await equipBestGear(ctx)
  }
  await equipBestGear(ctx)
  await reclaimStations(ctx)
}
