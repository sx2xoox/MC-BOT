import { attempt, type Ctx } from '../core/context.ts'
import { EXIT_OBSIDIAN } from '../core/planner.ts'
import { toolTier, DIAMOND_TIER } from '../core/items.ts'
import { dig, inReach, pickup } from '../skills/blocks.ts'
import { findBlocks } from '../skills/gather.ts'
import { count } from '../skills/inventory.ts'
import { goNear } from '../skills/move.ts'
import { feet } from '../skills/world.ts'

const FRAME_RANGE = 8

/** 네더에 도착하자마자 나온 포탈의 틀을 캐 간다. 요새 위로 나가는 포탈과 드래곤 앞의 벽에 쓴다. */
export async function salvage(ctx: Ctx) {
  const { bot, memory, log } = ctx
  const have = () => count(bot, 'obsidian')
  const pick = () => bot.inventory.items().some((i) => toolTier(i.name, 'pickaxe') >= DIAMOND_TIER)
  for (let fails = 0; have() < EXIT_OBSIDIAN && fails < 4 && pick();) {
    const under = feet(bot).offset(0, -1, 0)
    // 위에서부터 캐야 밑의 것을 딛고 닿는다. 발밑은 맨 나중에
    const next = findBlocks(ctx, ['obsidian'], FRAME_RANGE, (p) => !memory.banned(p), 40)
      .sort((a, b) => Number(a.equals(under)) - Number(b.equals(under)) || Number(inReach(ctx, b)) - Number(inReach(ctx, a)) || b.y - a.y)[0]
    if (!next) break
    if (!((inReach(ctx, next) || await attempt(goNear(ctx, next, 3, 10_000))) && await attempt(dig(ctx, next)))) { memory.ban(next); fails++; continue }
    ctx.progress()
    if (!findBlocks(ctx, ['obsidian'], FRAME_RANGE, (p) => inReach(ctx, p), 1).length || have() + 4 >= EXIT_OBSIDIAN) await attempt(pickup(ctx, FRAME_RANGE, (n) => n === 'obsidian', 8000))
  }
  await attempt(pickup(ctx, FRAME_RANGE, (n) => n === 'obsidian', 8000))
  log.event('salvage', { have: have() }, `도착한 포탈에서 흑요석 ${have()}개를 챙김`)
  memory.salvage = false
}
