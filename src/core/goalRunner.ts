import type { Vec3 } from 'vec3'
import { GOALS } from '../goals/index.ts'
import { dropJunk, equipBestGear, snapshot } from '../skills/inventory.ts'
import { canHeal } from '../skills/combat.ts'
import { reclaimStations } from '../skills/craft.ts'
import { distance, explore } from '../skills/move.ts'
import { findBlocks } from '../skills/gather.ts'
import { bunker } from '../skills/shelter.ts'
import { tunnelAlong } from '../skills/tunnel.ts'
import { DIRS, at, dimensionOf, feet, isEnclosed, isNight, reachesSky } from '../skills/world.ts'
import { inDen } from '../skills/den.ts'
import type { Ctx } from './context.ts'
import type { EngineHooks, Task } from './engine.ts'
import { nextStage, provisionedNow, type Stage } from './planner.ts'

const LOOP_MS = 40_000
const LOOP_STARTS = 12

/**
 * 광석에 다가갔다가 용암을 피해 물러나기를 되풀이하면 좌표가 계속 바뀌어 끼임 감지기가 속는다.
 * 짧은 시간에 목표를 여러 번 다시 시작했는데 자리도 소지품도 그대로면 되풀이로 본다.
 */
export function createLoopDetector(now: () => number = Date.now) {
  let starts: { t: number; pos: Vec3; items: number }[] = []
  return {
    stuck({ bot }: Pick<Ctx, 'bot'>): boolean {
      const t = now()
      const items = bot.inventory.items().reduce((n, i) => n + i.count, 0)
      const pos = bot.entity.position.clone()
      starts = [...starts.filter((s) => t - s.t < LOOP_MS && s.items === items && s.pos.distanceTo(pos) < 6), { t, pos, items }]
      if (starts.length < LOOP_STARTS) return false
      starts = []
      return true
    },
  }
}

/** 이 자리를 위험 지역으로 표시하고 용암·물 반대쪽으로 굴을 파 멀리 옮긴다. */
async function leaveArea(ctx: Ctx) {
  const { bot, memory, log } = ctx
  const here = feet(bot)
  log.event('loop', { pos: here }, `제자리 되풀이, 자리를 옮김 @ ${here}`)
  memory.markDanger(here)
  const liquids = findBlocks(ctx, ['lava', 'water'], 10, undefined, 40)
  const pull = (d: Vec3) => liquids.reduce((sum, p) => sum + p.minus(here).dot(d), 0)
  memory.mineHeading = DIRS.reduce((best, d, i) => (pull(d) < pull(DIRS[best]) ? i : best), (memory.mineHeading + 2) % 4)
  if (reachesSky(bot) && !isNight(bot)) await explore(ctx, 2)
  else await tunnelAlong(ctx, 16, () => 0, () => feet(bot).distanceTo(here) > 14)
}

/** 인벤토리 스캔 → 다음 단계 선택. 매 태스크마다 처음부터 다시 판단한다. */
export function createGoalRunner(): EngineHooks {
  let lastStage: Stage | null = null
  let failures = 0
  const loop = createLoopDetector()

  function currentStage(ctx: Ctx): Stage {
    const s = snapshot(ctx.bot)
    // 다쳤는데 먹을 것이 없으면 저절로 낫지 않는다. 미뤄 둔 사냥을 앞당긴다
    const until = ctx.memory.deferred.get('GET_FOOD') ?? 0
    if (ctx.bot.health <= 10 && !canHeal(ctx.bot) && until > Date.now() + 2 * 60_000) ctx.memory.deferred.delete('GET_FOOD')
    if (provisionedNow(s, ctx.memory)) ctx.memory.provisioned = true
    const stage = nextStage(s, ctx.memory, ctx.memory.deferredStages())
    // 미뤄 둔 단계가 남았는데 클리어로 치지 않는다
    return stage === 'CLEAR' ? nextStage(s, ctx.memory) : stage
  }

  return {
    ready: ({ bot }) => !!at(bot, feet(bot)),

    nextTask(ctx): Task | null {
      const { memory, log, bot } = ctx
      const loose = memory.stations.some((s) => distance(bot, s.pos) < (isNight(bot) || dimensionOf(bot) === 'the_nether' ? 12 : 80))
      // 엔드에서 화로를 주우러 나서면 연기 속으로 내려서거나 허공으로 떨어진다. 드래곤 단계가 손 닿는 것만 챙긴다
      if (loose && dimensionOf(bot) !== 'the_end') return { name: '작업대·화로 회수', run: reclaimStations }

      const stage = currentStage(ctx)
      if (stage !== lastStage) {
        log.event('stage', { from: lastStage, to: stage }, `${lastStage ?? '시작'} → ${stage}`)
        lastStage = stage
        failures = 0
      }
      if (stage === 'CLEAR') { // 다 끝나 서 있는 것은 되풀이가 아니다
        memory.den = null
        return dimensionOf(bot) === 'the_nether' && !isEnclosed(bot) ? { name: '몸 숨기기', run: bunker } : null
      }
      if (loop.stuck(ctx) && !inDen(bot, memory.den) && dimensionOf(bot) !== 'the_end') return { name: '되풀이 탈출', run: leaveArea }
      return { name: stage, run: async (c) => { await equipBestGear(c); await dropJunk(c); await GOALS[stage](c); failures = 0 } }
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
