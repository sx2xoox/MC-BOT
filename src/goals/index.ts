import type { Stage } from '../core/planner.ts'
import type { Ctx } from '../core/context.ts'
import { village } from './village.ts'
import { getWood } from './getWood.ts'
import { blazeRods } from './blazeRods.ts'
import { beds } from './beds.ts'
import { bow } from './bow.ts'
import { salvage } from './salvage.ts'
import { barter } from './barter.ts'
import { paysPearls } from '../skills/inventory.ts'
import { pearls } from './pearls.ts'
import { leaveNether } from './leaveNether.ts'
import { dragon } from './dragon.ts'
import { stronghold } from './stronghold.ts'
import { stoneTools } from './stoneTools.ts'
import { getFood } from './getFood.ts'
import { getIron } from './getIron.ts'
import { smeltAndGear } from './smeltAndGear.ts'
import { enterNether } from './enterNether.ts'
import { getDiamonds } from './getDiamonds.ts'
import { getObsidian } from './getObsidian.ts'
import { netherKit } from './netherKit.ts'
import { surviveNight } from './surviveNight.ts'

/**
 * 단계별 실행 함수. 완료 판정은 planner.ts의 isStageDone이 맡으므로
 * 각 함수는 "완료에 가까워지는 일"만 하고 언제든 중단·재실행될 수 있어야 한다.
 * 새 단계는 planner.STAGES에 이름을 추가하고 여기에 함수를 등록하면 된다.
 */
export const GOALS: Record<Exclude<Stage, 'CLEAR'>, (ctx: Ctx) => Promise<void>> = {
  VILLAGE: village,
  GET_WOOD: getWood,
  STONE_TOOLS: stoneTools,
  GET_FOOD: getFood,
  GET_IRON: getIron,
  SMELT_AND_GEAR: smeltAndGear,
  DIAMOND_TOOLS: getDiamonds,
  DIAMOND_ARMOR: getDiamonds,
  NETHER_KIT: netherKit,
  OBSIDIAN: getObsidian,
  BEDS: beds,
  BOW: bow,
  ENTER_NETHER: enterNether,
  SALVAGE: salvage,
  BLAZE_RODS: blazeRods,
  PEARLS: (ctx) => (paysPearls(ctx.bot) ? barter(ctx) : pearls(ctx)),
  LEAVE_NETHER: leaveNether,
  STRONGHOLD: stronghold,
  DRAGON: dragon,
  SURVIVE_NIGHT: surviveNight,
}
