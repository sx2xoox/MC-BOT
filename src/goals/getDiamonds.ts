import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { DIAMOND_ORES, DIAMOND_TIER, GOLD_ORES, IRON_ORES } from '../core/items.ts'
import { bestTool, canCast, ironCount, missingDiamond } from '../core/planner.ts'
import { makeGoldBoots, wantsGold } from '../skills/boots.ts'
import { craft, keepSparePickaxe, reclaimStations } from '../skills/craft.ts'
import { diamondDepth, findBlocks, huntOre } from '../skills/gather.ts'
import { count, equipBestGear, snapshot } from '../skills/inventory.ts'
import { bunker } from '../skills/shelter.ts'

/** 장화 몫의 금을 이만큼 찾아도 없으면 그냥 간다. 네더에는 금이 흔해 들어가서도 만든다 */
const DIAMOND_MS = 80_000

/** 다이아를 캐서 모이는 대로 곡괭이 → 검 → 갑옷을 만든다. */
export async function getDiamonds(ctx: Ctx) {
  const { bot, memory } = ctx
  const next = () => missingDiamond(snapshot(bot))[0]
  const ready = () => { const n = next(); return !n || count(bot, 'diamond') >= n.diamonds }
  const since = memory.diamondsSince ??= Date.now()
  // 들어가는 포탈은 용암을 굳혀 만들고 나올 때는 그 포탈로 돌아오면 된다. 피글린 앞에서 신을 금 장화만 갖추면 다이아를 찾지 않는다
  const enough = () => bestTool(snapshot(bot), 'pickaxe') < DIAMOND_TIER && !count(bot, 'diamond') && canCast(snapshot(bot)) && !memory.banned('cast') && (!wantsGold(ctx) || Date.now() - since > DIAMOND_MS)
  while (next()) {
    if (enough()) {
      await makeGoldBoots(ctx)
      await reclaimStations(ctx)
      memory.deferred.set('DIAMOND_TOOLS', Date.now() + 60 * 60_000)
      ctx.log.event('defer', { stage: 'DIAMOND_TOOLS' }, '다이아 없이 용암으로 포탈을 굳히러 감')
      return
    }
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
      await huntOre(ctx, names, () => ready() || enough(), diamondDepth(bot))
    } catch (err) {
      if (err instanceof SkillFailed) memory.mineHeading = (memory.mineHeading + 1) % 4
      throw err
    }
  }
}
