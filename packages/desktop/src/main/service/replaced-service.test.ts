import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { adoptable } from "./replaced-service"

describe("adoptable", () => {
  const start = async (replaces: boolean, stop: () => Promise<unknown> = async () => undefined) => {
    const stops: string[] = []
    const adopted = await Effect.runPromise(
      adoptable({ found: "old engine", replaces, stop: () => (stops.push("stop"), stop()) }),
    )
    return { adopted, stops: stops.length }
  }

  test("adopts a running service of this version and leaves it running", async () => {
    expect(await start(false)).toEqual({ adopted: "old engine", stops: 0 })
  })

  test("stops the service of a replaced copy instead of adopting it", async () => {
    expect(await start(true)).toEqual({ adopted: undefined, stops: 1 })
  })

  test("still starts the new copy when the old service would not stop", async () => {
    expect(await start(true, () => Promise.reject(new Error("busy")))).toEqual({ adopted: undefined, stops: 1 })
  })
})
