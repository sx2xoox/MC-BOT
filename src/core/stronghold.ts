/** 엔더 요새 위치 계산. 월드에 의존하지 않는 순수 계산이라 단독 테스트가 가능하다. */
export interface Ray { x: number; z: number; dx: number; dz: number }

/** 첫 고리의 요새 셋은 원점에서 이 거리 안에 120도 간격으로 놓인다 */
export const RING = { min: 1280, max: 2816 }
/** 네더에서 나갈 거리(네더 좌표). 어느 방향이든 첫 고리 한가운데쯤에 떨어진다 */
export const EXIT_RADIUS = 230

/** 눈은 요새 시작 청크의 모서리를 향해 곧게 난다 */
const snap = (v: number) => Math.round(v / 16) * 16

/** 두 번 던진 눈이 가리키는 곳. 거의 나란하거나 뒤쪽에서 만나면 null */
export function crossing(a: Ray, b: Ray): { x: number; z: number } | null {
  const det = a.dx * b.dz - a.dz * b.dx
  if (Math.abs(det) < 1e-9) return null
  const t = ((b.x - a.x) * b.dz - (b.z - a.z) * b.dx) / det
  const u = ((b.x - a.x) * a.dz - (b.z - a.z) * a.dx) / det
  if (t < 0 || u < 0) return null
  return { x: a.x + a.dx * t, z: a.z + a.dz * t }
}

/** 두 번 잰 방향에 가장 잘 맞는 청크. 가까이서 두 번 던지면 거리 오차가 크므로, 만난 점 앞뒤의 청크 가운데 두 방향에서 가장 덜 벗어난 것을 고른다. */
export function locate(a: Ray, b: Ray, slack = 400): { x: number; z: number } | null {
  const hit = crossing(a, b)
  if (!hit) return null
  const norm = Math.hypot(a.dx, a.dz)
  const ux = a.dx / norm, uz = a.dz / norm
  const far = Math.hypot(hit.x - a.x, hit.z - a.z)
  const off = (r: Ray, x: number, z: number) => Math.abs((x - r.x) * r.dz - (z - r.z) * r.dx) / Math.hypot(r.dx, r.dz) / Math.max(16, Math.hypot(x - r.x, z - r.z))
  let best: { x: number; z: number } | null = null, bestOff = Infinity
  for (let t = Math.max(0, far - slack); t <= far + slack; t += 4) {
    const x = snap(a.x + ux * t), z = snap(a.z + uz * t)
    const o = off(a, x, z) + off(b, x, z)
    if (o < bestOff) { best = { x, z }; bestOff = o }
  }
  return best
}

/** 네더의 (x, z)에서 가장 가까운, 첫 고리 밑의 나갈 자리 */
export function exitPoint(x: number, z: number): { x: number; z: number } {
  const r = Math.hypot(x, z)
  if (r < 1) return { x: EXIT_RADIUS, z: 0 }
  // 이미 고리 안이면 옮기지 않는다
  if (r * 8 > RING.min + 200 && r * 8 < RING.max - 200) return { x, z }
  return { x: (x / r) * EXIT_RADIUS, z: (z / r) * EXIT_RADIUS }
}
