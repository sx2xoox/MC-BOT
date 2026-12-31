import type { Ctx } from '../core/context.ts'
import { tunnelAlong } from '../skills/tunnel.ts'
import { reachesSky } from '../skills/world.ts'

/** 지하에 있으면 계단을 파서 지상으로 올라간다. */
export async function ensureSurface(ctx: Ctx) {
  if (!reachesSky(ctx.bot)) await tunnelAlong(ctx, 160, () => 1, () => reachesSky(ctx.bot))
}
