import 'prismarine-entity'

declare module 'prismarine-entity' {
  interface Entity {
    /** prismarine-physics가 매 틱 갱신하지만 공식 타입에는 빠져 있다. */
    isInWater?: boolean
    isInLava?: boolean
  }
}

declare module 'mineflayer-pathfinder' {
  interface Movements { liquidCost: number }
}
