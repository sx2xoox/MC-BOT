import type { Bot } from 'mineflayer'
import type { Block } from 'prismarine-block'
import type { Recipe } from 'prismarine-recipe'
import type { Window } from 'prismarine-windows'
import itemLoader from 'prismarine-item'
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
  if (legacy(bot)) return legacyClick(bot, window, slot, button, mode)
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

const legacy = (bot: Bot) => bot.registry.supportFeature('transactionPacketExists')
/** 내용이 틀린 클릭. 1.16 이하의 서버는 누른 대로 처리한 뒤, 내 말과 결과가 다르면 창 전체를 다시 보내 준다 */
const WRONG = { present: true, itemId: 1, itemCount: 99, nbtData: undefined }
// 라이브러리가 1부터 쓰는 번호와 겹치지 않게 한다. 모르는 번호의 거절에는 라이브러리가 대신 답해 준다
let action = 20_000
const sendLegacy = (bot: Bot, windowId: number, slot: number, mouseButton: number, mode: number) => {
  action = action >= 30_000 ? 20_000 : action + 1
  bot._client.write('window_click', { windowId, slot, mouseButton, action, mode, item: WRONG })
  return action
}
/** 내 번호의 답, 창 내용, 커서에 든 것이 차례로 온다. 창을 열 때도 커서가 한 번 오므로 번호를 본 뒤의 것만 내 클릭의 결과다 */
async function legacyClick(bot: Bot, window: Window, slot: number, button: number, mode: number) {
  const Item = (itemLoader as unknown as (r: unknown) => { fromNotch(i: unknown): Window['selectedItem'] })(bot.registry)
  let timer: NodeJS.Timeout | undefined
  let answered = false, mine = 0
  const answer = (p: { action: number }) => { if (p.action === mine) answered = true }
  let heard = (_: { windowId: number; item: unknown }) => {}
  const synced = new Promise<void>((resolve, reject) => {
    heard = (p) => { if (answered && p.windowId === -1) { window.selectedItem = Item.fromNotch(p.item); resolve() } }
    bot._client.on('transaction', answer)
    bot._client.on('set_slot', heard)
    timer = setTimeout(() => reject(new SkillFailed('창 클릭에 서버가 응답하지 않음')), 5000)
  })
  mine = sendLegacy(bot, window.id, slot, button, mode)
  try { await synced } finally { clearTimeout(timer); bot._client.removeListener('transaction', answer); bot._client.removeListener('set_slot', heard) }
}
/**
 * 라이브러리의 장착과 버리기는 결과를 예측해 보내는데, 그사이 블록 하나만 주워도 개수가 어긋나 옛 서버가 거절한다.
 * 옛 버전에서는 이것들도 서버가 돌려준 결과를 따르게 바꾼다.
 */
export function useServerClicks(bot: Bot) {
  if (!legacy(bot)) return
  const HOTBAR = 36, SWAP = 2, DROP = 4
  const open = () => (bot.currentWindow ?? bot.inventory) as Window
  const libraryEquip = bot.equip.bind(bot)
  bot.clickWindow = (slot, button, mode) => click(bot, open(), slot, button, mode)
  bot.tossStack = (item) => click(bot, open(), item.slot, 1, DROP)
  bot.toss = async (type, _metadata, n) => {
    for (let left = n ?? 1; left > 0;) {
      const window = open()
      const source = window.slots.find((i, slot) => slot >= window.inventoryStart && slot < window.inventoryEnd && i?.type === type)
      if (!source) throw new SkillFailed('버릴 것이 없음')
      const whole = source.count <= left
      left -= whole ? source.count : 1
      await click(bot, window, source.slot, whole ? 1 : 0, DROP)
    }
  }
  bot.equip = async (item, destination) => {
    const from = typeof item === 'number' ? bot.inventory.findInventoryItem(item, null, false)?.slot : item.slot
    if (from === undefined) throw new SkillFailed('장착할 것이 없음')
    const hand = !destination || destination === 'hand'
    if (hand && from >= HOTBAR && from < HOTBAR + 9) return libraryEquip(item, destination)
    if (hand) {
      const empty = bot.inventory.slots.slice(HOTBAR, HOTBAR + 9).findIndex((i) => !i)
      nextHand = (nextHand + 1) % 9
      bot.setQuickBarSlot(empty >= 0 ? empty : nextHand)
      await click(bot, bot.inventory as Window, from, bot.quickBarSlot, SWAP)
      bot.updateHeldItem()
      return
    }
    const to = bot.getEquipmentDestSlot(destination)
    await click(bot, bot.inventory as Window, from, LEFT, PICK)
    await click(bot, bot.inventory as Window, to, LEFT, PICK)
    if (bot.inventory.selectedItem) await click(bot, bot.inventory as Window, from, LEFT, PICK)
  }
}
let nextHand = 0

/** 가방 전체를 서버에서 다시 받는다 */
export function requestInventory(bot: Bot) {
  if (legacy(bot)) { sendLegacy(bot, 0, -999, 0, 0); return }
  bot._client.write('window_click', { windowId: 0, stateId: -1, slot: -999, mouseButton: 0, mode: 0, changedSlots: [], cursorItem: emptyCursor(bot) })
}

/** 빈 커서의 표현이 프로토콜 버전마다 다르다. */
function emptyCursor({ registry }: Bot) {
  if (registry.version['>=']('1.21.5')) return undefined
  return registry.supportFeature('itemsWithComponents') ? { itemCount: 0 } : { present: false }
}

/** 가방 안쪽 칸을 손에 든 빠른 칸과 바꾼다. 떨어지는 중처럼 기다릴 틈이 없을 때 쓴다 */
export function swapToHand(bot: Bot, slot: number) {
  if (legacy(bot)) { sendLegacy(bot, 0, slot, bot.quickBarSlot, 2); return }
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

/** 같은 것이 여러 칸에 흩어져 있으면 한 묶음으로 모은다. 금 조각은 캘 때마다 다른 칸에 들어가 가방을 채운다 */
export async function gatherStacks(bot: Bot) {
  const window = bot.inventory as Window
  for (let n = 0; n < 12; n++) {
    const items = bot.inventory.items().filter((i) => i.count < i.stackSize && !i.nbt)
    const pair = items.flatMap((a) => items.filter((b) => b.slot !== a.slot && b.type === a.type && b.metadata === a.metadata && a.count + b.count <= a.stackSize).map((b) => [b, a]))[0]
    if (!pair) return
    await click(bot, window, pair[0].slot, LEFT, PICK)
    await click(bot, window, pair[1].slot, LEFT, PICK)
    if (window.selectedItem) await click(bot, window, pair[0].slot, LEFT, PICK)
  }
}

/** 작은 조각 아홉을 하나로 뭉치는 것을 한꺼번에 한다. 묶음을 들고 아홉 칸에 끌어 고르게 나눈 뒤 결과를 통째로 꺼낸다 */
export async function mergeNine(bot: Bot, table: Block, type: number) {
  standUp(bot)
  const window = (await bot.openBlock(table)) as Window
  const cells = [1, 2, 3, 4, 5, 6, 7, 8, 9]
  const DRAG = 5
  const stacks = () => window.slots.map((i, slot) => ({ slot, n: slot >= window.inventoryStart && slot < window.inventoryEnd && i?.type === type ? i.count : 0 })).filter((s) => s.n).sort((a, b) => b.n - a.n)
  try {
    // 주울 때마다 다른 칸에 들어가 아홉이 안 되는 묶음으로만 흩어져 있기도 하다
    for (let s = stacks(); s.length > 1 && s[0].n < 9; s = stacks()) {
      await click(bot, window, s[1].slot, LEFT, PICK)
      await click(bot, window, s[0].slot, LEFT, PICK)
    }
    for (let n = 0; n < 9; n++) {
      // 나누고 남은 부스러기가 앞 칸에 돌아와 있으므로 많이 든 칸부터 집는다
      const source = stacks()[0]
      if (!source || source.n < 9 || (window.slots[9]?.count ?? 0) + 7 > 64) break
      await click(bot, window, source.slot, LEFT, PICK)
      await click(bot, window, -999, 0, DRAG)
      for (const c of cells) await click(bot, window, c, 1, DRAG)
      await click(bot, window, -999, 2, DRAG)
      if (window.selectedItem) await click(bot, window, source.slot, LEFT, PICK)
    }
    if (!window.slots[0]) throw new SkillFailed('뭉친 결과가 나오지 않음')
    await takeAll(bot, window, 0)
  } finally { bot.closeWindow(window) }
}

/** 낡은 것 둘을 겹쳐 하나로 고친다. 남은 내구도를 더하고 5%를 덤으로 받는다 */
export async function mend(bot: Bot, type: number) {
  try {
    await deal(bot, bot.inventory, type, [1, 2])
    if (bot.inventory.slots[0]?.type !== type) throw new SkillFailed('고친 것이 나오지 않음')
    await takeAll(bot, bot.inventory, 0)
  } finally { bot._client.write('close_window', { windowId: 0 }) }
}
