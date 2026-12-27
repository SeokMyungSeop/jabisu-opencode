import { expect, test } from "bun:test"
import { signOut } from "./account"

test("signs out by removing every stored sign-in of the account, then reads the lists again", async () => {
  const done: string[] = []
  const list = (name: string) => ({
    invalidate: () => void done.push(`invalidate ${name}`),
    sync: async () => void done.push(`sync ${name}`),
  })
  const server = {
    client: {
      integration: {
        get: async (input: object) => {
          expect(input).toEqual({ integrationID: "jabisu-account", location: { directory: "C:/작업실" } })

          return {
            data: {
              connections: [{ type: "credential", id: "crd_1" }, { type: "env" }, { type: "credential", id: "crd_2" }],
            },
          }
        },
      },
      credential: { remove: async (input: { credentialID: string }) => void done.push(`remove ${input.credentialID}`) },
    },
    data: {
      location: {
        default: () => ({ directory: "C:/작업실" }),
        integration: list("integration"),
        provider: list("provider"),
        model: list("model"),
      },
    },
  }

  // SAFETY: a server that answers only what signing out asks of it.
  await signOut(server as never)
  expect(done.slice(0, 2)).toEqual(["remove crd_1", "remove crd_2"])
  expect(done.slice(2).toSorted()).toEqual(
    ["integration", "model", "provider"].flatMap((name) => [`invalidate ${name}`, `sync ${name}`]).toSorted(),
  )
})
