import { Vec3 } from 'vec3'
import { attempt, type Ctx } from '../core/context.ts'
import { exitObsidian } from '../core/planner.ts'
import { toolTier, DIAMOND_TIER } from '../core/items.ts'
import { dig, inReach, pickup, placeFiller } from '../skills/blocks.ts'
import { findBlocks } from '../skills/gather.ts'
import { count, fillerCount, snapshot } from '../skills/inventory.ts'
import { goNear } from '../skills/move.ts'
import { at, badDrop, feet, isSolid } from '../skills/world.ts'

const FRAME_RANGE = 8
/** 가까운 것부터 반지름 r 안의 칸 */
const ring = (r: number) => Array.from({ length: (2 * r + 1) ** 2 }, (_, i) => new Vec3((i % (2 * r + 1)) - r, 0, Math.floor(i / (2 * r + 1)) - r)).sort((a, b) => a.norm() - b.norm())

/** 네더에 도착하자마자 나온 포탈의 틀을 캐 간다. 요새 위로 나가는 포탈과 드래곤 앞의 벽에 쓴다. */
export async function salvage(ctx: Ctx, want = exitObsidian(snapshot(ctx.bot))) {
  const { bot, memory, log } = ctx
  const have = () => count(bot, 'obsidian')
  const pick = () => bot.inventory.items().some((i) => toolTier(i.name, 'pickaxe') >= DIAMOND_TIER)
  // 적과 싸우다 자리를 떴으면 돌아온다. 캐 놓은 흑요석을 두고 가면 네더에서 나갈 수 없다
  const from = memory.salvageFrom
  if (from && from.distanceTo(bot.entity.position) < 96) { if (from.distanceTo(bot.entity.position) > 3) await attempt(goNear(ctx, from, 2, 20_000)) }
  else { memory.salvageFrom = feet(bot); memory.salvageTries = 0 }
  // 허공에 뜬 포탈이면 둘레부터 메운다. 캔 흑요석이 용암으로 떨어지고, 마지막 발판까지 캐면 봇도 떨어진다
  const base = feet(bot)
  const gaps = ring(2).map((d) => base.plus(d).offset(0, -1, 0)).filter((p) => !isSolid(at(bot, p)) && badDrop(bot, p, 6))
  if (gaps.length > 2) for (const p of gaps) if (fillerCount(bot) > 16) await attempt(placeFiller(ctx, p))
  for (let fails = 0; have() < want && fails < 4 && pick();) {
    const under = feet(bot).offset(0, -1, 0)
    // 위에서부터 캐야 밑의 것을 딛고 닿는다. 발밑은 맨 나중에
    const next = findBlocks(ctx, ['obsidian'], FRAME_RANGE, (p) => !memory.banned(p), 40)
      .sort((a, b) => Number(a.equals(under)) - Number(b.equals(under)) || Number(inReach(ctx, b)) - Number(inReach(ctx, a)) || b.y - a.y)[0]
    if (!next) break
    if (!((inReach(ctx, next) || await attempt(goNear(ctx, next, 3, 10_000))) && await attempt(dig(ctx, next)))) { memory.ban(next); fails++; continue }
    ctx.progress()
    if (!findBlocks(ctx, ['obsidian'], FRAME_RANGE, (p) => inReach(ctx, p), 1).length || have() + 4 >= want) await attempt(pickup(ctx, FRAME_RANGE, (n) => n === 'obsidian', 8000))
  }
  await attempt(pickup(ctx, FRAME_RANGE * 2, (n) => n === 'obsidian', 8000))
  log.event('salvage', { have: have() }, `도착한 포탈에서 흑요석 ${have()}개를 챙김`)
  memory.salvageTries++
  if (have() < want && memory.salvageTries < 3 && pick()) return
  memory.salvage = false
  memory.salvageFrom = undefined
}
