import type { Interrupt } from '../core/engine.ts'
import { nextStage, worksUnderground } from '../core/planner.ts'
import { attempt, type Ctx } from '../core/context.ts'
import { snapshot } from '../skills/inventory.ts'
import { bunker, canUseBed, sleepInBed, waitInside } from '../skills/shelter.ts'
import { explore } from '../skills/move.ts'
import { isNight, reachesSky } from '../skills/world.ts'

/** 지금 단계가 굴 안에서도 계속할 수 있는 일인가 */
const canKeepDigging = ({ bot, memory }: Ctx) => {
  const s = snapshot(bot)
  return worksUnderground(nextStage(s, memory, memory.deferredStages()), s)
}

/**
 * 밤이 되면: 침대 → 자고 넘김. 없으면 벙커.
 * 채굴 단계라면 벙커에서 그대로 땅속 작업을 이어가 밤 시간을 버리지 않는다.
 */
export const night: Interrupt = {
  name: '야간 대피',
  priority: 40,
  should: (ctx) => isNight(ctx.bot) && (reachesSky(ctx.bot) || !canKeepDigging(ctx)),
  async run(ctx) {
    const { bot } = ctx
    if (reachesSky(bot)) {
      if (canUseBed(ctx) && await sleepInBed(ctx)) return
      if (bot.entity.isInWater) await explore(ctx)
      // 막을 블록도 팔 땅도 없는 곳이면 자리를 옮겨 다시 시도한다
      if (!(await attempt(bunker(ctx)))) { await explore(ctx); return }
    }
    if (canKeepDigging(ctx)) return
    await waitInside(ctx, () => !isNight(bot) || canKeepDigging(ctx))
  },
}
