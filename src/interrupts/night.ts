import type { Interrupt } from '../core/engine.ts'
import { nextStage, worksUnderground } from '../core/planner.ts'
import { attempt, type Ctx } from '../core/context.ts'
import { snapshot } from '../skills/inventory.ts'
import { bunker, canUseBed, sinkDown, sleepInBed, waitInside } from '../skills/shelter.ts'
import { explore } from '../skills/move.ts'
import { isEnclosed, isNight, reachesSky } from '../skills/world.ts'

/** 지금 단계가 굴 안에서도 계속할 수 있는 일인가 */
const canKeepDigging = ({ bot, memory }: Ctx) => {
  const s = snapshot(bot)
  return worksUnderground(nextStage(s, memory, memory.deferredStages()), s)
}

/** 깊은 협곡 바닥은 하늘과 이어져 있어도 지상이 아니다. 거기서 숨어 봐야 밤새 시간만 버린다 */
const DEEP_Y = 40
const outside = ({ bot }: Ctx) => reachesSky(bot) && bot.entity.position.y > DEEP_Y

let exposures: number[] = []

/**
 * 밤이 되면: 침대 → 자고 넘김. 없으면 벙커.
 * 채굴 단계라면 벙커에서 그대로 땅속 작업을 이어가 밤 시간을 버리지 않는다.
 */
export const night: Interrupt = {
  name: '야간 대피',
  priority: 40,
  should: (ctx) => isNight(ctx.bot) && (outside(ctx) || !canKeepDigging(ctx)),
  async run(ctx) {
    const { bot } = ctx
    const hid = outside(ctx) && !isEnclosed(bot)
    if (reachesSky(bot)) {
      if (canUseBed(ctx) && await sleepInBed(ctx)) return
      if (bot.entity.isInWater) await explore(ctx)
      // 막을 블록도 팔 땅도 없는 곳이면 자리를 옮겨 다시 시도한다
      if (!(await attempt(bunker(ctx)))) { await explore(ctx); return }
    }
    if (canKeepDigging(ctx)) {
      // 비탈의 지표 바로 밑에서는 옆으로 한 칸만 파도 하늘이 열려 숨고 뚫기를 밤새 되풀이한다
      const now = Date.now()
      exposures = [...exposures.filter((t) => now - t < 30_000), ...(hid ? [now] : [])]
      if (hid && exposures.length >= 2) await sinkDown(ctx, 5, undefined, 3)
      return
    }
    await waitInside(ctx, () => !isNight(bot) || canKeepDigging(ctx))
  },
}
