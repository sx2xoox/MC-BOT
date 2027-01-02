import { far, GRIDS, netherSpots, spots, strongholds, type Spot } from '../core/seedmap.ts'

/**
 * 달리기 좋은 시드를 고른다: npx tsx src/tools/findSeed.ts [훑을 개수] [보여 줄 개수] [시작 시드]
 * 마을이 시작점 곁에 있고, 네더에서 보루와 요새가 가깝고, 요새에서 지상 요새까지 덜 걷는 순.
 */
const MAX_VILLAGE = 130, MAX_FORTRESS = 130, MAX_BASTION = 160

export interface Plan { seed: bigint; cost: number; village: Spot; fortress: Spot; bastion: Spot; stronghold: Spot }
export function rate(seed: bigint): Plan | null {
  const { fortresses: [fortress], bastions: [bastion] } = netherSpots(seed)
  if (!fortress || !bastion || far(fortress) > MAX_FORTRESS || far(bastion) > MAX_BASTION) return null
  const village = spots(seed, GRIDS.village)[0]
  if (far(village) > MAX_VILLAGE) return null
  // 첫째 요새의 거리만 정확하다. 네더에서 잰 거리로, 여덟 칸이 한 칸이다
  const sh = strongholds(seed)[0], stronghold = { x: sh.x / 8, z: sh.z / 8 }
  const gate = { x: village.x / 8, z: village.z / 8 }
  const cost = far(village) + 1.5 * (far(bastion, gate) + far(fortress, bastion) + far(stronghold, fortress))
  return { seed, cost, village, fortress, bastion, stronghold: sh }
}

if (process.argv[1]?.endsWith('findSeed.ts')) {
  const [n, top, start] = [Number(process.argv[2] ?? 200_000), Number(process.argv[3] ?? 10), BigInt(process.argv[4] ?? 1)]
  const found: Plan[] = []
  for (let i = 0; i < n; i++) { const p = rate(start + BigInt(i)); if (p) found.push(p) }
  const at = (p: Spot) => `${p.x},${p.z}`
  for (const p of found.sort((a, b) => a.cost - b.cost).slice(0, top)) console.log(`${p.seed} 점수 ${Math.round(p.cost)} 마을 ${at(p.village)} 보루 ${at(p.bastion)} 네더요새 ${at(p.fortress)} 엔드요새 ${at(p.stronghold)}`)
}
