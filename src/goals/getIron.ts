import { SkillFailed, type Ctx } from '../core/context.ts'
import { COAL_TARGET, coalCount, ironCount, ironNeeded, isStageDone } from '../core/planner.ts'
import { keepSparePickaxe } from '../skills/craft.ts'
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
    await keepSparePickaxe(ctx, 'pickaxe', 2)
    // 맨몸으로 30개를 다 모을 때까지 버티는 것보다, 모이는 대로 입는 편이 훨씬 덜 죽는다
    // 스피드런은 필요한 철이 적어, 두 번 굽느라 기다리는 1분이 더 아깝다
    if (s.route !== 'speedrun' && needIron && ironCount(s) >= BATCH_IRON && coalCount(s) >= 3) { await smeltAndGear(ctx); continue }
    try {
      await huntOre(ctx, oreNames(needIron, needCoal), () => { const n = state(); return !n.needIron && !n.needCoal })
    } catch (err) {
      if (!(err instanceof SkillFailed)) throw err
      memory.mineHeading = (memory.mineHeading + 1) % 4
      throw err
    }
  }
}
