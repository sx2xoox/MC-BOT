import { GOALS } from '../goals/index.ts'
import { equipBestGear, snapshot } from '../skills/inventory.ts'
import { reclaimStations } from '../skills/craft.ts'
import { distance, explore } from '../skills/move.ts'
import { at, feet, isNight } from '../skills/world.ts'
import type { Ctx } from './context.ts'
import type { EngineHooks, Task } from './engine.ts'
import { nextStage, type Stage } from './planner.ts'

/** 인벤토리 스캔 → 다음 단계 선택. 매 태스크마다 처음부터 다시 판단한다. */
export function createGoalRunner(): EngineHooks {
  let lastStage: Stage | null = null
  let failures = 0

  function currentStage(ctx: Ctx): Stage {
    const s = snapshot(ctx.bot)
    const stage = nextStage(s, ctx.memory, ctx.memory.deferredStages())
    // 미뤄 둔 단계가 남았는데 클리어로 치지 않는다
    return stage === 'CLEAR' ? nextStage(s, ctx.memory) : stage
  }

  return {
    ready: ({ bot }) => !!at(bot, feet(bot)),

    nextTask(ctx): Task | null {
      const { memory, log, bot } = ctx
      const loose = memory.stations.some((s) => distance(bot, s.pos) < (isNight(bot) ? 12 : 80))
      if (loose) return { name: '작업대·화로 회수', run: reclaimStations }

      const stage = currentStage(ctx)
      if (stage !== lastStage) {
        log.event('stage', { from: lastStage, to: stage }, `${lastStage ?? '시작'} → ${stage}`)
        lastStage = stage
        failures = 0
      }
      if (stage === 'CLEAR') {
        if (!memory.cleared) {
          memory.cleared = true
          log.record('stage1ClearMs', '1단계 클리어', memory.fromScratch === true)
          log.event('summary', { ...ctx.stats }, JSON.stringify(ctx.stats))
          bot.chat('1단계 클리어!')
        }
        return null
      }
      return { name: stage, run: async (c) => { await equipBestGear(c); await GOALS[stage](c); failures = 0 } }
    },

    async onFailure(ctx) {
      await ctx.sleep(500)
      // 같은 자리에서 계속 실패하면 환경이 문제이므로 장소를 옮긴다
      if (++failures % 3 === 0 && !isNight(ctx.bot)) {
        ctx.log.event('relocate', { failures }, `연속 ${failures}회 실패, 장소 이동`)
        await explore(ctx, 2)
      }
    },
  }
}
