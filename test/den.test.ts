import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Vec3 } from 'vec3'
import { denShell } from '../src/skills/den.ts'

test('스포너 방의 껍질은 안쪽 5×5×2칸을 빈틈없이 두른다', () => {
  const s = new Vec3(100, 70, -40)
  const shell = new Set(denShell(s).map(String))
  assert.equal(shell.size, 25 * 2 + 4 * 5 * 2)
  const seen = new Set([String(s)]), queue = [s]
  while (queue.length) {
    const p = queue.pop()!
    for (const d of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const n = p.offset(d[0], d[1], d[2])
      if (shell.has(String(n)) || seen.has(String(n))) continue
      seen.add(String(n)); queue.push(n)
      assert.ok(seen.size <= 50, '껍질 밖으로 샌다')
    }
  }
  assert.equal(seen.size, 50)
})
