import type { Bot } from 'mineflayer'
import type { Block } from 'prismarine-block'
import type { Recipe } from 'prismarine-recipe'
import type { Window } from 'prismarine-windows'
import { SkillFailed } from '../core/context.ts'

/**
 * 창 클릭은 전부 여기를 거친다. mineflayer의 craft·furnace 함수는 결과를 예측하며 연달아 클릭하는데,
 * Paper는 클릭마다 창 상태를 되돌려 보내 예측이 덮어써지고 재료가 사라져 보인다.
 * 그래서 한 번 클릭할 때마다 서버가 보내 준 실제 창 상태를 받은 뒤 다음 클릭을 정한다.
 */
const LEFT = 0
const RIGHT = 1
const PICK = 0
const SHIFT = 1

async function click(bot: Bot, window: Window, slot: number, button: number, mode: number) {
  const event = `setWindowItems:${window.id}`
  let timer: NodeJS.Timeout | undefined
  let done = () => {}
  const synced = new Promise<void>((resolve, reject) => {
    done = resolve
    bot.once(event as never, done as never)
    timer = setTimeout(() => reject(new SkillFailed('창 클릭에 서버가 응답하지 않음')), 5000)
  })
  // 있을 수 없는 상태 번호(-1)를 보내면 서버는 클릭을 처리한 뒤 창 전체 상태를 돌려준다
  bot._client.write('window_click', { windowId: window.id, stateId: -1, slot, mouseButton: button, mode, changedSlots: [], cursorItem: emptyCursor(bot) })
  try { await synced } finally { clearTimeout(timer); bot.removeListener(event as never, done as never) }
}
/** 빈 커서의 표현이 프로토콜 버전마다 다르다. */
function emptyCursor({ registry }: Bot) {
  if (registry.version['>=']('1.21.5')) return undefined
  return registry.supportFeature('itemsWithComponents') ? { itemCount: 0 } : { present: false }
}

/** 가방 안쪽 칸을 손에 든 빠른 칸과 바꾼다. 떨어지는 중처럼 기다릴 틈이 없을 때 쓴다 */
export function swapToHand(bot: Bot, slot: number) {
  bot._client.write('window_click', { windowId: 0, stateId: -1, slot, mouseButton: bot.quickBarSlot, mode: 2, changedSlots: [], cursorItem: emptyCursor(bot) })
}

/** 인벤토리의 type 아이템을 dests 각 칸에 하나씩 넣는다. */
export async function deal(bot: Bot, window: Window, type: number, dests: number[]) {
  const left = [...dests]
  while (left.length) {
    const source = window.slots.findIndex((i, slot) => slot >= window.inventoryStart && slot < window.inventoryEnd && i?.type === type)
    if (source < 0) throw new SkillFailed('재료가 모자람')
    await click(bot, window, source, LEFT, PICK)
    if (window.selectedItem?.type !== type) throw new SkillFailed('재료를 집지 못함')
    while (left.length && window.selectedItem) await click(bot, window, left.shift()!, RIGHT, PICK)
    if (window.selectedItem) await click(bot, window, source, LEFT, PICK)
  }
}

export const takeAll = (bot: Bot, window: Window, slot: number) => click(bot, window, slot, LEFT, SHIFT)

/**
 * 웅크린 채로는 작업대도 화로도 열리지 않고, 손에 든 블록을 놓으려 든다.
 * 웅크리고 적을 때리면 서버는 그 공격 패킷을 보고 웅크린 것으로 적어 두는데, 1.21.3~1.21.5에서는 라이브러리가 일어섰다는 것을
 * 서버가 듣지 않는 패킷으로 알려 영영 풀리지 않는다. 그래서 열기 전에 옛 방식으로 직접 알린다.
 */
export function standUp(bot: Bot) {
  bot.setControlState('sneak', false)
  if (!bot.registry.version['>=']('1.21.6')) bot._client.write('entity_action', { entityId: bot.entity.id, actionId: 'stop_sneaking', jumpBoost: 0 })
}

/** 레시피대로 제작 칸을 채우고 결과를 꺼낸다. table이 없으면 인벤토리의 2x2 칸을 쓴다. */
export async function craftByClicks(bot: Bot, recipe: Recipe, table?: Block) {
  if (table) standUp(bot)
  const window = (table ? await bot.openBlock(table) : bot.inventory) as Window
  const width = table ? 3 : 2
  try {
    const cells = new Map<number, number[]>()
    const put = (type: number, slot: number) => { if (type >= 0) cells.set(type, [...(cells.get(type) ?? []), slot]) }
    recipe.inShape?.forEach((row, y) => row.forEach((cell, x) => put(cell.id, 1 + x + y * width)))
    if (!recipe.inShape) recipe.ingredients?.forEach((cell, i) => put(cell.id, 1 + i))
    for (const [type, slots] of cells) await deal(bot, window, type, slots)
    if (window.slots[0]?.type !== recipe.result.id) throw new SkillFailed('제작 결과가 나오지 않음')
    await takeAll(bot, window, 0)
  } finally {
    // 칸에 남은 재료는 창을 닫을 때 서버가 돌려준다
    if (table) bot.closeWindow(window)
    else bot._client.write('close_window', { windowId: 0 })
  }
}

/** 낡은 것 둘을 겹쳐 하나로 고친다. 남은 내구도를 더하고 5%를 덤으로 받는다 */
export async function mend(bot: Bot, type: number) {
  try {
    await deal(bot, bot.inventory, type, [1, 2])
    if (bot.inventory.slots[0]?.type !== type) throw new SkillFailed('고친 것이 나오지 않음')
    await takeAll(bot, bot.inventory, 0)
  } finally { bot._client.write('close_window', { windowId: 0 }) }
}
