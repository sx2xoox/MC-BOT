import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { DIAMOND_ORES, DIAMOND_TIER, GOLD_ORES, IRON_ORES } from '../core/items.ts'
import { bestTool, ironCount, missingDiamond } from '../core/planner.ts'
import { makeGoldBoots, wantsGold } from '../skills/boots.ts'
import { craft, keepSparePickaxe, reclaimStations } from '../skills/craft.ts'
import { diamondDepth, findBlocks, huntOre } from '../skills/gather.ts'
import { count, equipBestGear, snapshot } from '../skills/inventory.ts'
import { bunker } from '../skills/shelter.ts'

/** 다이아를 캐서 모이는 대로 곡괭이 → 검 → 갑옷을 만든다. */
export async function getDiamonds(ctx: Ctx) {
  const { bot, memory } = ctx
  const next = () => missingDiamond(snapshot(bot))[0]
  const ready = () => { const n = next(); return !n || count(bot, 'diamond') >= n.diamonds }
  while (next()) {
    if (ready()) {
      // 금이 덜 모였어도 가까이 보이는 것까지만 캐고 간다
      for (let i = 0; i < 4 && wantsGold(ctx) && findBlocks(ctx, GOLD_ORES, 24, (p) => !memory.dangerous(p)).length; i++) await attempt(huntOre(ctx, GOLD_ORES, () => !wantsGold(ctx), diamondDepth(bot)))
      await attempt(bunker(ctx))
      await craft(ctx, next().item)
      await makeGoldBoots(ctx)
      await reclaimStations(ctx)
      await equipBestGear(ctx)
      return // 도구·갑옷 단계를 다시 판정한다
    }
    const s = snapshot(bot)
    if (bestTool(s, 'pickaxe') < DIAMOND_TIER) await keepSparePickaxe(ctx, 'stone_pickaxe', 1)
    // 철 곡괭이가 깨질 때를 대비해 지나는 길의 철도 3개까지 챙긴다
    const names = [...DIAMOND_ORES, ...(ironCount(s) < 3 ? IRON_ORES : []), ...(wantsGold(ctx) ? GOLD_ORES : [])]
    try {
      await huntOre(ctx, names, ready, diamondDepth(bot))
    } catch (err) {
      if (err instanceof SkillFailed) memory.mineHeading = (memory.mineHeading + 1) % 4
      throw err
    }
  }
}
