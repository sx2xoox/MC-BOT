import { createRequire } from 'node:module'

interface Box { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }
type Axis = 'X' | 'Y' | 'Z'

const EPS = 1e-7

/**
 * prismarine-physics는 충돌 판정에 허용 오차가 없다. 벽에 붙으면 좌표가 2.3 - 0.3 = 1.9999999999999998이 되어
 * 벽을 이미 지나친 것으로 보고 블록 속으로 걸어 들어가고, 서버가 되돌리기를 반복해 그 자리에 갇힌다.
 * 바닐라처럼 1e-7의 오차를 허용하게 바꾼다.
 */
export function fixCollisions() {
  const AABB = createRequire(import.meta.url)('prismarine-physics/lib/aabb') as { prototype: Record<string, unknown> }
  const overlaps = (a: Box, b: Box, axis: Axis) => a[`max${axis}`] > b[`min${axis}`] + EPS && a[`min${axis}`] < b[`max${axis}`] - EPS
  const compute = (axis: Axis, others: [Axis, Axis]) => function (this: Box, other: Box, offset: number) {
    if (!others.every((o) => overlaps(other, this, o))) return offset
    if (offset > 0 && other[`max${axis}`] <= this[`min${axis}`] + EPS) return Math.min(Math.max(0, this[`min${axis}`] - other[`max${axis}`]), offset)
    if (offset < 0 && other[`min${axis}`] >= this[`max${axis}`] - EPS) return Math.max(Math.min(0, this[`max${axis}`] - other[`min${axis}`]), offset)
    return offset
  }
  AABB.prototype.computeOffsetX = compute('X', ['Y', 'Z'])
  AABB.prototype.computeOffsetY = compute('Y', ['X', 'Z'])
  AABB.prototype.computeOffsetZ = compute('Z', ['X', 'Y'])
}
