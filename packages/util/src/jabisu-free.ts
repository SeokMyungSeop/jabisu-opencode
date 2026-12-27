/**
 * When 자비수's free console closes (명상, 2026-12-27): the free models are supported through January 2027, in Korean time.
 * From then on the app offers it nowhere, and the console refuses with a word of thanks and the ways on.
 */
export const FREE_CLOSES = Date.parse("2027-02-01T00:00:00+09:00")

export const freeOpen = (now: number) => now < FREE_CLOSES
