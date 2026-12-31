import type { Ctx } from '../core/context.ts'
import { waitInside } from '../skills/shelter.ts'

/** 밀폐된 벙커에서 밤을 넘긴다. 밤 카운트는 ops/tracker.ts가 센다. */
export async function surviveNight(ctx: Ctx) {
  await waitInside(ctx, () => ctx.memory.nightsSurvived >= 1)
}
