import { attempt, SkillFailed, type Ctx } from '../core/context.ts'
import { dig, findStationSpot, pickup, placeAt } from '../skills/blocks.ts'
import { fillBucket, findWater } from '../skills/bucket.ts'
import { craft, reclaimStations } from '../skills/craft.ts'
import { approachOre, findBlocks } from '../skills/gather.ts'
import { count } from '../skills/inventory.ts'
import { explore } from '../skills/move.ts'
import { smelt } from '../skills/smelt.ts'
import { tunnelAlong } from '../skills/tunnel.ts'
import { feet, exposed, at, isNight, reachesSky } from '../skills/world.ts'
import { ensureSurface } from './surface.ts'

/** 네더 준비물: 부싯돌과 부시, 물 양동이 */
export async function netherKit(ctx: Ctx) {
  const { bot } = ctx
  if (!count(bot, 'flint_and_steel')) {
    if (!count(bot, 'flint')) await getFlint(ctx)
    if (!count(bot, 'iron_ingot')) await smelt(ctx, 'raw_iron', 1)
    await craft(ctx, 'flint_and_steel')
    await reclaimStations(ctx)
  }
  if (!count(bot, 'water_bucket')) await seek(ctx, '물', () => !!findWater(ctx), () => fillBucket(ctx))
}

/** 자갈 하나를 놓고 캐기를 되풀이한다. 캘 때마다 10% 확률로 부싯돌이 나온다. */
async function getFlint(ctx: Ctx) {
  const { bot, memory } = ctx
  const nearest = () => findBlocks(ctx, ['gravel'], 48, (p) => !memory.dangerous(p) && exposed(bot, p))[0]
  await seek(ctx, '자갈', () => !!nearest(), async () => {
    if (count(bot, 'gravel')) return true
    const gravel = nearest()
    if (!gravel) return false
    if (!(await approachOre(ctx, gravel, isNight(bot)))) { memory.ban(gravel); return false }
    await dig(ctx, gravel)
    await pickup(ctx, 5, (n) => n === 'gravel' || n === 'flint', 5000)
    return count(bot, 'gravel') + count(bot, 'flint') > 0
  })
  for (let i = 0; i < 80 && !count(bot, 'flint'); i++) {
    if (!count(bot, 'gravel')) throw new SkillFailed('자갈이 떨어짐')
    const spot = await findStationSpot(ctx)
    await placeAt(ctx, spot, 'gravel')
    if (at(bot, spot)?.name === 'gravel') await dig(ctx, spot)
    await pickup(ctx, 4, (n) => n === 'gravel' || n === 'flint', 3000)
  }
}

/** 물과 자갈은 얕은 땅속에 많다. 지상은 아니어서 밤에도 안전하다. */
const NIGHT_SEARCH_Y = 35

/** 얻을 때까지 지상을 돌아다닌다. 땅속에서 올라가는 도중에 보이면 거기서 멈추고, 밤에는 땅속만 뒤진다. */
async function seek(ctx: Ctx, what: string, visible: () => boolean, take: () => Promise<boolean>) {
  for (let i = 0; i < 10; i++) {
    let found = false
    await attempt((async () => { found = await take() })())
    if (found) return
    if (isNight(ctx.bot)) await tunnelAlong(ctx, 24, () => (feet(ctx.bot).y < NIGHT_SEARCH_Y ? 1 : 0), visible)
    else if (!reachesSky(ctx.bot)) await ensureSurface(ctx, visible)
    else await explore(ctx)
  }
  throw new SkillFailed(`${what}을(를) 찾지 못함`)
}
