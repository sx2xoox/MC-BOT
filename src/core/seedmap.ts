/** 서버를 띄우지 않고 시드만으로 구조물 자리를 셈한다(1.16). 바이옴까지는 모르므로 "있을 수 있는 자리"다 */

const MULT = 0x5deece66dn, MASK = (1n << 48n) - 1n
/** 자바의 난수 */
class JavaRandom {
  private s: bigint
  constructor(seed: bigint) { this.s = (seed ^ MULT) & MASK }
  next(bits: number): number { this.s = (this.s * MULT + 0xbn) & MASK; return Number(BigInt.asIntN(32, this.s >> BigInt(48 - bits))) }
  nextInt(n: number): number {
    if ((n & -n) === n) return Number((BigInt(n) * BigInt(this.next(31))) >> 31n)
    for (;;) { const bits = this.next(31), v = bits % n; if (bits - v + (n - 1) <= 0x7fffffff) return v }
  }
  nextDouble(): number { return (this.next(26) * 0x8000000 + this.next(27)) / 2 ** 53 }
}

export interface Spot { x: number; z: number }
interface Grid { spacing: number; separation: number; salt: number }
export const GRIDS = {
  village: { spacing: 32, separation: 8, salt: 10387312 },
  shipwreck: { spacing: 24, separation: 4, salt: 165745295 },
  ruinedPortal: { spacing: 40, separation: 15, salt: 34222645 },
  nether: { spacing: 27, separation: 4, salt: 30084232 },
} satisfies Record<string, Grid>

const spotIn = (seed: bigint, g: Grid, rx: number, rz: number): Spot & { rnd: JavaRandom } => {
  const rnd = new JavaRandom(BigInt.asIntN(64, BigInt(rx) * 341873128712n + BigInt(rz) * 132897987541n + seed + BigInt(g.salt)))
  const room = g.spacing - g.separation
  const x = (rx * g.spacing + rnd.nextInt(room)) * 16, z = (rz * g.spacing + rnd.nextInt(room)) * 16
  return { x, z, rnd }
}
const AROUND = [-2, -1, 0, 1]
export const far = (a: Spot, b: Spot = { x: 0, z: 0 }) => Math.hypot(a.x - b.x, a.z - b.z)

/** 원점 둘레의 자리를 가까운 것부터 */
export function spots(seed: bigint, g: Grid, from: Spot = { x: 0, z: 0 }): Spot[] {
  return AROUND.flatMap((rx) => AROUND.map((rz) => { const { x, z } = spotIn(seed, g, rx, rz); return { x, z } })).sort((a, b) => far(a, from) - far(b, from))
}
/** 네더에서는 한 자리에 요새 아니면 보루가 선다 */
export function netherSpots(seed: bigint, from: Spot = { x: 0, z: 0 }): { fortresses: Spot[]; bastions: Spot[] } {
  const size = GRIDS.nether.spacing * 16, cx = Math.round(from.x / size), cz = Math.round(from.z / size)
  const all = AROUND.flatMap((rx) => AROUND.map((rz) => { const { x, z, rnd } = spotIn(seed, GRIDS.nether, cx + rx, cz + rz); return { x, z, fortress: rnd.nextInt(5) < 2 } })).sort((a, b) => far(a, from) - far(b, from))
  return { fortresses: all.filter((s) => s.fortress), bastions: all.filter((s) => !s.fortress) }
}
/** 엔더 포탈이 있는 첫 고리의 요새 셋. 실제 자리는 바이옴에 맞춰 백 칸쯤 옮겨진다 */
export function strongholds(seed: bigint): Spot[] {
  const rnd = new JavaRandom(seed)
  const angle = rnd.nextDouble() * Math.PI * 2
  return [0, 1, 2].map((i) => {
    const a = angle + (i * Math.PI * 2) / 3
    const d = 4 * 32 + (rnd.nextDouble() - 0.5) * 32 * 2.5
    rnd.nextInt(1 << 30) // 자리 옮기기에 쓰는 난수는 바이옴에 달려 있어 둘째부터는 거리가 어림값이다
    return { x: Math.round(Math.cos(a) * d) * 16, z: Math.round(Math.sin(a) * d) * 16 }
  })
}
