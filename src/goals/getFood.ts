import { attempt, type Ctx } from '../core/context.ts'
import { COOKABLE } from '../core/items.ts'
import { cookedCount, foodTarget, gearComplete, NETHER_FOOD } from '../core/planner.ts'
import { count, dropJunk, snapshot } from '../skills/inventory.ts'
import { craft, craftOnce, reclaimStations } from '../skills/craft.ts'
import { findPrey, hunt } from '../skills/hunt.ts'
import { explore } from '../skills/move.ts'
import { ensureFuel, plankFuel, smelt } from '../skills/smelt.ts'
import { tunnelAlong } from '../skills/tunnel.ts'
import { reachesSky } from '../skills/world.ts'
import { ensureSurface } from './surface.ts'

const rawTypes = (ctx: Ctx) => Object.keys(COOKABLE).filter((n) => count(ctx.bot, n) > 0)
export const rawCount = (ctx: Ctx) => count(ctx.bot, (n) => n in COOKABLE)
const MAX_EXPLORE = 10
const MAX_TRAPPED = 4
/** 고기 서너 개로 블레이즈 방에 들어가면 한두 번 데고 나서 낫지 못해 죽는다. 그만큼도 없으면 더 멀리까지 찾는다 */
const LEAN = 6, LEAN_EXPLORE = 24

/** 사냥 → 목탄/석탄으로 굽기. 동물이 없으면 이 단계를 잠시 미루고 다음 단계로 넘어간다. */
export async function getFood(ctx: Ctx) {
  const { bot, memory, log } = ctx
  await bake(ctx)
  const had = snapshot(bot)
  if (had.route === 'speedrun' && !gearComplete(had) && cookedCount(had) >= NETHER_FOOD) { memory.foodSecured = true; return } // 빵이 이만하면 짐승을 찾으러 올라가지 않는다
  const target = foodTarget(snapshot(bot))
  const missing = () => target - cookedCount(snapshot(bot)) - rawCount(ctx)
  if (missing() > 0) await ensureSurface(ctx)
  // 동물이 드문 데서 시작하면 찾아 헤매느라 몇 분을 쓴다. 기록을 잴 때는 조금만 찾아보고 철부터 캔다
  const speedrun = snapshot(bot).route === 'speedrun'
  const hurry = speedrun && !gearComplete(snapshot(bot))
  for (let explored = 0, trapped = 0; missing() > 0;) {
    const prey = findPrey(ctx)
    await dropJunk(ctx) // 가방이 차 있으면 잡아도 고기를 줍지 못한다
    if (prey) { await attempt(hunt(ctx, prey)); continue }
    // 한 번 더 둘러보는 데 7초, 네더 앞에서 모자라 지상까지 올라오는 데는 6분이 든다
    if (explored >= (!hurry ? (speedrun && cookedCount(snapshot(bot)) + rawCount(ctx) < LEAN ? LEAN_EXPLORE : MAX_EXPLORE) : rawCount(ctx) >= NETHER_FOOD ? 2 : 8) || trapped >= MAX_TRAPPED) {
      if (hurry && rawCount(ctx) >= 3) { memory.foodSecured = true; return } // 모자란 것은 네더에 가기 전에 채운다
      if (!hurry && rawCount(ctx) > 0) break // 모은 만큼이라도 굽는다
      const minutes = trapped >= MAX_TRAPPED || bot.health <= 10 ? 2 : bot.food <= 12 ? 5 : 10
      memory.deferred.set('GET_FOOD', Date.now() + minutes * 60_000)
      log.event('defer', { stage: 'GET_FOOD' }, `주변에 동물이 없어 식량 단계를 ${minutes}분 미룸`)
      return
    }
    const from = bot.entity.position.clone()
    await explore(ctx)
    if (bot.entity.position.distanceTo(from) > 12) { explored++; continue }
    // 구덩이나 물가에 갇혀 걸어 나갈 길이 없는 것이지 동물이 없는 것이 아니다. 파서 빠져나온다
    trapped++
    await attempt(tunnelAlong(ctx, 16, () => 1, () => !!findPrey(ctx) && reachesSky(bot)))
  }

  const s = snapshot(bot)
  if (s.route === 'speedrun' && !gearComplete(s)) { if (missing() <= 0) memory.foodSecured = true; return } // 철을 구울 때 함께 굽는다

  await cookRaw(ctx)
  if (cookedCount(snapshot(bot)) >= target) memory.foodSecured = true
}

/** 마을에서 챙긴 건초로 빵을 만든다. 건초 하나가 밀 아홉, 밀 셋이 빵 하나다 */
async function bake(ctx: Ctx) {
  const { bot } = ctx
  while (count(bot, 'hay_block')) if (!(await attempt(craftOnce(ctx, 'wheat')))) break
  for (let n = 0; n < 16 && count(bot, 'wheat') >= 3; n++) if (!(await attempt(craft(ctx, 'bread')))) break
  await reclaimStations(ctx)
}

/** 가진 날고기를 모두 굽는다. 구우면 허기를 세 배, 회복에 드는 포만감은 여덟 배 준다 */
export async function cookRaw(ctx: Ctx) {
  const { bot } = ctx
  // 연료: 석탄 → 원목으로 만든 목탄 → 판자
  await attempt(ensureFuel(ctx, rawTypes(ctx).length))
  for (const raw of rawTypes(ctx)) {
    // 화로를 여러 개 쓰면 석탄이 계산보다 빨리 떨어질 수 있어 매번 확인한다
    const coalReady = await attempt(ensureFuel(ctx, 1))
    await smelt(ctx, raw, 64, coalReady ? undefined : await plankFuel(ctx, count(bot, raw)))
  }
}
