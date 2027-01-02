import type { Bot } from 'mineflayer'
import { Vec3 } from 'vec3'
import { at } from './world.ts'

/** 몸 둘레로 이만큼까지 본다. 불은 칸에 스치기만 해도 0.5초마다 데고, 몸에도 옮겨붙는다 */
const REACH = 0.35, EVERY_MS = 150

/**
 * 몸에 닿는 불을 털어낸다. 네더랙에 붙은 불은 저절로 꺼지지 않아, 그 위에 서서 싸우면 몇십 초 만에 죽는다.
 * 불은 한 번 치면 꺼지므로 싸움을 끊지 않고 물리 틱에서 바로 친다.
 */
export function beatOutFires(bot: Bot): () => void {
  const last = new Map<string, number>()
  const tick = () => {
    const { x, y, z } = bot.entity.position
    for (let cx = Math.floor(x - 0.3 - REACH); cx <= Math.floor(x + 0.3 + REACH); cx++)
      for (let cz = Math.floor(z - 0.3 - REACH); cz <= Math.floor(z + 0.3 + REACH); cz++)
        for (let cy = Math.floor(y - 0.1); cy <= Math.floor(y + 1.8); cy++) {
          const p = new Vec3(cx, cy, cz)
          if (!/^(soul_)?fire$/.test(at(bot, p)?.name ?? '') || Date.now() - (last.get(String(p)) ?? 0) < EVERY_MS) continue
          last.set(String(p), Date.now())
          if (last.size > 100) last.clear()
          bot._client.write('block_dig', { status: 0, location: p, face: 1, sequence: 0 })
          bot.swingArm('right')
        }
  }
  bot.on('physicsTick', tick)
  return () => { bot.removeListener('physicsTick', tick) }
}
