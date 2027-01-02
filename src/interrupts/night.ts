import type { Interrupt } from '../core/engine.ts'
import { beforeNether, eyesReady, nextStage, worksUnderground } from '../core/planner.ts'
import { attempt, type Ctx } from '../core/context.ts'
import { armorPieces, threats } from '../skills/combat.ts'
import { isBed } from '../core/items.ts'
import { find, hasBow, hasShield, snapshot } from '../skills/inventory.ts'
import { bunker, canUseBed, sinkDown, sleepInBed, waitInside } from '../skills/shelter.ts'
import { explore, leavePortal } from '../skills/move.ts'
import { canSleepNow, dimensionOf, isEnclosed, isNight, reachesSky } from '../skills/world.ts'

/** 지금 단계가 굴 안에서도 계속할 수 있는 일인가 */
const canKeepDigging = ({ bot, memory }: Ctx) => {
  const s = snapshot(bot)
  return worksUnderground(nextStage(s, memory, memory.deferredStages()), s)
}

/** 깊은 협곡 바닥은 하늘과 이어져 있어도 지상이 아니다. 거기서 숨어 봐야 밤새 시간만 버린다 */
const DEEP_Y = 40
// 잎은 하늘이 비치는 것으로 치므로, 잎까지 써서 사방을 막았으면 지상에 있는 것이 아니다
const outside = ({ bot }: Ctx) => reachesSky(bot) && !isEnclosed(bot) && bot.entity.position.y > DEEP_Y

/** 거미와 스켈레톤은 밤에 나오고, 네더를 나온 뒤로는 밤을 새우며 기다리지 않는다. 덤비는 적만 상대하며 계속 간다 */
const trekking = ({ bot, memory }: Ctx) => {
  const s = snapshot(bot), stage = nextStage(s, memory, memory.deferredStages())
  // 먹을 것이 없어도 몸이 성하면 밤에 사냥을 나가고, 다쳤으면 아침까지 숨는다
  return ['STRONGHOLD', 'BOW', 'BEDS'].includes(stage) || (stage === 'GET_FOOD' && (eyesReady(s, memory) || beforeNether(s, memory)) && bot.health >= 12)
}

/** 그래도 엔드에 가져갈 침대가 있으면 10초 들여 자고 낮에 가는 편이 낫다. 적이 가까워 못 자면 조금 더 가서 다시 해 본다 */
const canNap = (ctx: Ctx) => trekking(ctx) && outside(ctx) && canSleepNow(ctx.bot) && !!find(ctx.bot, isBed) && !ctx.bot.entity.isInWater && !ctx.memory.banned('nap') &&
  (hasBow(ctx.bot) || nextStage(snapshot(ctx.bot), ctx.memory, ctx.memory.deferredStages()) !== 'BOW') // 활시위를 줄 거미는 밤에만 나온다

/** 땅속에서 일하다 밤이 되어도 마을에서 챙긴 침대가 있으면 그 자리에서 자고 넘긴다. 곧 물과 나무를 구하러 지상에 나가야 한다 */
const napBelow = (ctx: Ctx) => snapshot(ctx.bot).route === 'speedrun' && dimensionOf(ctx.bot) === 'overworld' && !trekking(ctx) && !outside(ctx) && canSleepNow(ctx.bot) && !!find(ctx.bot, isBed) &&
  ctx.bot.entity.onGround && !ctx.bot.entity.isInWater && !threats(ctx.bot).length && !ctx.memory.banned('nap')

let exposures: number[] = []
let outingUntil = 0

/** 갖출 것을 갖췄으면 밤에도 잠깐은 바깥일을 할 수 있다. 다치면 바로 그만둔다. */
const outing = ({ bot }: Ctx) => Date.now() < outingUntil && bot.health >= 12
// 스피드런은 흉갑과 방패까지만 만든다
const geared = ({ bot }: Ctx) => armorPieces(bot) >= 1 && hasShield(bot) && bot.health >= 16

/**
 * 밤이 되면: 침대 → 자고 넘김. 없으면 벙커.
 * 채굴 단계라면 벙커에서 그대로 땅속 작업을 이어가 밤 시간을 버리지 않는다.
 */
export const night: Interrupt = {
  name: '야간 대피',
  priority: 40,
  should: (ctx) => Date.now() > ctx.memory.divingUntil && (napBelow(ctx) || (canNap(ctx) && !ctx.bot.entity.isInWater) || (isNight(ctx.bot) && !trekking(ctx) && ((outside(ctx) && !outing(ctx)) || !canKeepDigging(ctx)))),
  async run(ctx) {
    const { bot } = ctx
    if (trekking(ctx) || napBelow(ctx)) { ctx.memory.ban('nap', 30_000); await sleepInBed(ctx); return }
    await leavePortal(ctx)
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
      exposures = [...exposures.filter((t) => now - t < 60_000), ...(hid ? [now] : [])]
      // 바로 앞 지상에 할 일이 있어 숨을 때마다 다시 나오는 것이면, 밤새 되풀이하느니 얼른 끝낸다
      if (hid && exposures.length >= 3 && geared(ctx)) {
        outingUntil = now + 60_000
        exposures = []
        ctx.log.event('night', { pos: bot.entity.position }, '장비를 갖춰 잠시 밤 바깥일을 함')
        return
      }
      if (hid && exposures.length >= 2) await sinkDown(ctx, 5, undefined, 3)
      return
    }
    await waitInside(ctx, () => !isNight(bot) || canKeepDigging(ctx) || (bot.health >= 18 && trekking(ctx))) // 몸이 나으면 아침을 기다리지 않고 나선다
  },
}
