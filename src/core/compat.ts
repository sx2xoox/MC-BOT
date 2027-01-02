import type { Entity } from 'prismarine-entity'

interface Named { name: string }
interface Registry { version: { '>=': (v: string) => boolean }; itemsByName: Record<string, Named>; blocksArray: { name: string }[] }

/** 1.17에서 얼어붙은 시간(7번)이 끼어들어, 그 전 버전은 뒤의 번호가 하나씩 작다 */
let shift = 0

/** 이 코드는 1.21의 이름과 번호로 쓰여 있다. 옛 버전에 접속하면 다른 것을 여기서 한 번에 맞춘다 */
export function adaptRegistry(registry: Registry) {
  shift = registry.version['>=']('1.17') ? 0 : 1
  // 1.17 전에는 광석을 캐면 광석 블록이 그대로 나와 그것을 굽는다
  for (const metal of ['iron', 'gold']) {
    const ore = registry.itemsByName[`${metal}_ore`]
    if (!shift || registry.itemsByName[`raw_${metal}`] || !ore) continue
    registry.itemsByName[`raw_${metal}`] = ore
    ore.name = `raw_${metal}`
  }
}

/** 몹의 상태값. index는 1.21의 번호 */
export const meta = (e: Entity | null | undefined, index: number): unknown =>
  (e?.metadata as unknown[] | undefined)?.[index >= 7 ? index - shift : index]
/** 짐승의 새끼 표시와 양의 털 색 */
export const BABY = 16, WOOL = 17

/** 떨어진 아이템의 이름. 방금 나타난 것은 내용이 아직 오지 않아 라이브러리가 예외를 낸다 */
export function dropName(e: Entity): string | undefined {
  try { return e.getDroppedItem()?.name } catch { return undefined }
}
