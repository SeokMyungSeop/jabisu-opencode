import type { ServerRef } from "../sdk"

/** The 자비수 account's integration, whose sign-in the app's connect dialog opens on. */
export const ACCOUNT = "jabisu-account"

/**
 * Signs out of the 자비수 account on this PC by removing its stored credential, as 「설정 › 공급자」 does; the server
 * then lists the providers and models again without it. The conversations here and in the account stay.
 */
export async function signOut(server: Pick<ServerRef, "client" | "data">) {
  const { client, data } = server
  const location = { directory: data.location.default().directory }
  const account = await client.integration.get({ integrationID: ACCOUNT, location })

  for (const connection of account.data.connections)
    if (connection.type === "credential") await client.credential.remove({ credentialID: connection.id })
  data.location.integration.invalidate()
  data.location.provider.invalidate()
  data.location.model.invalidate()
  await Promise.all([data.location.integration.sync(), data.location.provider.sync(), data.location.model.sync()])
}
