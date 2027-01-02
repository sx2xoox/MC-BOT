import type { Entity } from 'prismarine-entity'
import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { COOKABLE } from '../core/items.ts'
import { ARROWS, cookedCount, woodUnits } from '../core/planner.ts'
import { pickup } from '../skills/blocks.ts'
import { craft, ensureSticks, reclaimStations, uninterrupted } from '../skills/craft.ts'
import { findPrey, hunt } from '../skills/hunt.ts'
import { mend } from '../skills/clicks.ts'
import { count, dropJunk, hasBow, snapshot } from '../skills/inventory.ts'
import { leaveIsle } from '../skills/move.ts'
import { stockPicks } from '../skills/picks.ts'
import { isNight } from '../skills/world.ts'
import { getWood } from './getWood.ts'
import { getFlint } from './netherKit.ts'
import { wander } from './stronghold.ts'
import { ensureSurface } from './surface.ts'

/** 엔드 수정을 쏠 활과 화살. 모자라면 남은 수정은 기둥을 타고 올라가 칼로 깨면 되므로 오래 매달리지 않는다. */
const TIME_LIMIT = 6 * 60_000, CONTENT_AFTER = 3 * 60_000, CONTENT_ARROWS = 6
const RANGE = 40
const DROPS = (n: string) => /^(string|arrow|bow|feather)$/.test(n)

export async function bow(ctx: Ctx) {
  const { bot, memory, log } = ctx
  const have = (n: string) => count(bot, n)
  const batches = () => Math.ceil(Math.max(0, ARROWS - have('arrow')) / 4)
  const armed = () => hasBow(bot) && !batches()
  const giveUp = () => { memory.deferred.set('BOW', Date.now() + 60 * 60_000) }
  memory.bowSince ??= Date.now()
  const spent = Date.now() - memory.bowSince
  if (spent > TIME_LIMIT || (spent > CONTENT_AFTER && hasBow(bot) && have('arrow') >= CONTENT_ARROWS)) {
    log.event('bow', { bow: have('bow'), arrows: have('arrow') }, `활 준비를 그만둠 (활 ${have('bow')}, 화살 ${have('arrow')})`)
    memory.bowSince = undefined
    return giveUp()
  }
  await dropJunk(ctx)
  await stockPicks(ctx)
  await pickup(ctx, 12, DROPS, 6000) // 덤벼 온 스켈레톤과 거미를 잡고 떨어진 것도 줍는다
  const ready = Math.min(batches(), have('flint'), have('feather'))
  if (!hasBow(bot) && have('bow') >= 2) await attempt(uninterrupted(mend(bot, bot.registry.itemsByName.bow.id), 8000, '활 고치기'))
  if (((!hasBow(bot) && have('string') >= 3) || ready) && woodUnits(snapshot(bot)) < 6) await attempt(getWood(ctx, 8))
  if (!hasBow(bot) && have('string') >= 3) { await ensureSticks(ctx, 3); await craft(ctx, 'bow') }
  for (let n = 0; n < ready; n++) { await ensureSticks(ctx, 1); await craft(ctx, 'arrow') }
  await reclaimStations(ctx)
  if (armed()) { memory.bowSince = undefined; return }

  // 먹을 것이 떨어진 채 밤새 거미를 찾아다니면 굶는다
  const meals = count(bot, (n) => n in COOKABLE) + cookedCount(snapshot(bot))
  const meal = meals < 4 ? findPrey(ctx, 48) : undefined
  if (meal) { if (!(await attempt(hunt(ctx, meal)))) memory.ban(`prey${meal.id}`, 120_000); return }
  const wanted = [
    ...(!hasBow(bot) ? ['spider'] : []),
    ...(batches() ? ['skeleton', 'stray', 'bogged'] : []),
    ...(have('feather') < batches() ? ['chicken'] : []),
  ]
  const prey = nearest(ctx, wanted)
  if (prey) { if (!(await attempt(hunt(ctx, prey, DROPS)))) memory.ban(`prey${prey.id}`, 120_000); return }
  // 거미가 있어야 활이 되므로 활부터 구한 다음에 부싯돌을 캔다
  // 밤에는 자갈을 찾아 굴을 파느니 나와 있는 스켈레톤을 잡는 편이 빠르다
  if (hasBow(bot) && have('flint') < batches() && (have('gravel') || !isNight(bot)) && await attempt(getFlint(ctx, batches()))) return
  await ensureSurface(ctx)
  if (await leaveIsle(ctx)) return
  if (!(await attempt(wander(ctx)))) throw new SkillFailed('활 재료를 찾지 못함')
}

/** 화살이 떨어졌어도 깃털과 부싯돌(또는 자갈)이 남았으면 그 자리에서 더 만든다. 탑을 기둥으로 오르다 드래곤에 받히는 것보다 안전하다 */
export async function fletch(ctx: Ctx): Promise<boolean> {
  const { bot, memory } = ctx
  const have = (n: string) => count(bot, n)
  if (!hasBow(bot) || have('arrow') || !have('feather') || !(have('flint') || have('gravel')) || memory.banned('fletch')) return false
  memory.ban('fletch', 30_000)
  if (!have('flint')) await attempt(getFlint(ctx, 1))
  for (let n = Math.min(have('flint'), have('feather')); n > 0; n--) if (!(await attempt(ensureSticks(ctx, 1).then(() => craft(ctx, 'arrow'))))) break
  await reclaimStations(ctx)
  ctx.log.event('bow', { arrows: have('arrow') }, `화살을 더 만듦 (${have('arrow')}개)`)
  return have('arrow') > 0
}

function nearest({ bot, memory }: Ctx, names: string[]): Entity | undefined {
  const far = (e: Entity) => e.position.distanceTo(bot.entity.position)
  return Object.values(bot.entities)
    .filter((e) => names.includes(e.name ?? '') && e.isValid && !memory.banned(`prey${e.id}`) && far(e) < RANGE && Math.abs(e.position.y - bot.entity.position.y) < 8)
    .sort((a, b) => far(a) - far(b))[0]
}
