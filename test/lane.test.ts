import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Vec3 } from 'vec3'
import { laneHeading, laneOffset, pickCourse } from '../src/goals/blazeRods.ts'

test('네더 격자 가운데 줄까지의 거리', () => {
  assert.equal(laneOffset(184), 0)
  assert.equal(laneOffset(184 - 432), 0)
  assert.equal(laneOffset(100), 84)
  assert.equal(laneOffset(-200), -48)
})
test('줄에서 벗어났으면 줄로, 줄 위면 정한 방향으로', () => {
  assert.equal(laneHeading(0, new Vec3(0, 100, 184)), 0)
  assert.equal(laneHeading(0, new Vec3(0, 100, 100)), 1) // +z
  assert.equal(laneHeading(2, new Vec3(0, 100, 300)), 3) // -z
  assert.equal(laneHeading(3, new Vec3(100, 100, 0)), 0) // +x
  assert.equal(pickCourse(new Vec3(0, 100, 184)) % 2, 0)
  assert.equal(pickCourse(new Vec3(184, 100, 0)) % 2, 1)
})
