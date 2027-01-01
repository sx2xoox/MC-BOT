import type { Ctx } from '../core/context.ts'
import { stockPicks } from '../skills/picks.ts'
import { tunnelAlong } from '../skills/tunnel.ts'
import { reachesSky } from '../skills/world.ts'

/** 지하에 있으면 계단을 파서 지상으로 올라간다. 도중에 cancel이 true가 되면 그만둔다. */
export async function ensureSurface(ctx: Ctx, cancel: () => boolean = () => false) {
  if (reachesSky(ctx.bot)) return
  await stockPicks(ctx) // 맨손으로 돌을 파면 한 칸에 30초가 걸린다
  await tunnelAlong(ctx, 160, () => 1, () => reachesSky(ctx.bot) || cancel())
}
