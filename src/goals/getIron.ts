import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { STONE_TIER, toolTier } from '../core/items.ts'
import { COAL_TARGET, coalCount, ironCount, ironNeeded, isStageDone, stoneCount, woodNeeded, woodUnits } from '../core/planner.ts'
import { craft, reclaimStations } from '../skills/craft.ts'
import { huntOre, oreNames } from '../skills/gather.ts'
import { snapshot } from '../skills/inventory.ts'
import { explore } from '../skills/move.ts'
import { isNight } from '../skills/world.ts'
import { BATCH_IRON, smeltAndGear } from './smeltAndGear.ts'
import { ensureSurface } from './surface.ts'

const NO_PROGRESS_MS = 6 * 60_000

/** 석탄 8개와 철 풀셋에 필요한 만큼의 철(맨몸 기준 30개)을 캔다. */
export async function getIron(ctx: Ctx) {
  const { bot, memory } = ctx
  const state = () => {
    const s = snapshot(bot)
    const needIron = ironCount(s) < ironNeeded(s)
    return { s, needIron, needCoal: coalCount(s) < COAL_TARGET && (needIron || !isStageDone('GET_IRON', s, memory)) }
  }
  let best = -1
  let lastGain = Date.now()
  while (true) {
    const { s, needIron, needCoal } = state()
    if (!needIron && !needCoal) return
    const have = ironCount(s) + coalCount(s)
    if (have > best) { best = have; lastGain = Date.now() }
    if (Date.now() - lastGain > NO_PROGRESS_MS && !isNight(bot)) {
      ctx.log.event('relocate', {}, '광석이 안 나와 다른 지역으로 이동')
      await ensureSurface(ctx)
      await explore(ctx, 4)
      lastGain = Date.now()
    }
    await keepSparePickaxe(ctx)
    // 맨몸으로 30개를 다 모을 때까지 버티는 것보다, 모이는 대로 입는 편이 훨씬 덜 죽는다
    if (needIron && ironCount(s) >= BATCH_IRON && coalCount(s) >= 3) { await smeltAndGear(ctx); continue }
    try {
      await huntOre(ctx, oreNames(needIron, needCoal), () => { const n = state(); return !n.needIron && !n.needCoal })
    } catch (err) {
      if (!(err instanceof SkillFailed)) throw err
      memory.mineHeading = (memory.mineHeading + 1) % 4
      throw err
    }
  }
}

/** 땅속에서 곡괭이가 깨지기 전에 예비를 만든다. */
async function keepSparePickaxe(ctx: Ctx) {
  const s = snapshot(ctx.bot)
  const usable = s.tools.filter((n) => toolTier(n, 'pickaxe') >= STONE_TIER).length
  if (usable >= 2 || stoneCount(s) < 3 || woodUnits(s) < woodNeeded(s) + 1) return
  await attempt(craft(ctx, 'stone_pickaxe'))
  await reclaimStations(ctx)
}
