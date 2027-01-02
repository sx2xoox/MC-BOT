import { Vec3 } from 'vec3'
import { attempt, type Ctx } from '../core/context.ts'
import { exitPoint } from '../core/stronghold.ts'
import { travel } from './blazeRods.ts'
import { usePortal } from './enterNether.ts'
import { salvage } from './salvage.ts'
import { findDen, inDen, slipAway } from '../skills/den.ts'
import { count, fillerCount } from '../skills/inventory.ts'
import { findBlocks } from '../skills/gather.ts'
import { restock } from '../skills/route.ts'
import { offPerch } from '../skills/leap.ts'
import { leavePortal } from '../skills/move.ts'

const WALL_OBSIDIAN = 4, TRIP_BLOCKS = 32

/** 요새가 놓이는 고리 밑까지 네더로 질러간 뒤(한 칸이 지상의 여덟 칸) 가져온 흑요석으로 포탈을 지어 나간다. */
export async function leaveNether(ctx: Ctx) {
  const { bot, memory } = ctx
  // 다시 접속해 방을 잊었어도 스포너 곁이면 같은 자리를 다시 찾는다
  const spawner = memory.den ? undefined : findBlocks(ctx, ['spawner'], 6, undefined, 1)[0]
  const den = memory.den ?? (spawner ? findDen(ctx, spawner) : null)
  memory.den = null
  if (den && (inDen(bot, den) || spawner)) await slipAway(ctx, den)
  const p = bot.entity.position
  const to = exitPoint(p.x, p.z)
  // 엔더맨 사냥에 블록을 다 쓰고 길을 나서면 낭떠러지도 못 건너고, 적이 몰려도 숨지 못한다
  if (!memory.portal && fillerCount(bot) < TRIP_BLOCKS && !memory.banned('restock')) {
    memory.ban('restock', 60_000)
    await attempt(restock(ctx, TRIP_BLOCKS * 2))
  }
  if (!memory.portal && Math.hypot(to.x - p.x, to.z - p.z) > 40) return travel(ctx, new Vec3(Math.round(to.x), 117, Math.round(to.z)))
  await usePortal(ctx, 'overworld')
  await leavePortal(ctx)
  // 드래곤 앞의 벽은 침대 폭발을 견뎌야 한다. 나온 포탈의 틀에서 모자란 만큼만 캔다
  if (count(bot, 'obsidian') < WALL_OBSIDIAN) await attempt(salvage(ctx, WALL_OBSIDIAN))
  await offPerch(ctx)
}
