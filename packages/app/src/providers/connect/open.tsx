import type { useDialog } from "@opencode/ui/context/dialog"
import type { ServerConnection } from "@/runtime/server/registry"
import { SettingsServerDataScope } from "@/settings/server-scope"

/**
 * Opens the connect dialog at one server's default Location: on one integration's sign-in when `integration` names
 * it, otherwise on the list of every provider. `onClose` runs when the dialog goes away, connected or not.
 *
 * The dialog reads its server from context, and the places that open it this way (the 작업실 list, an extension's
 * page) stand outside any one server's screens, so it gets that server here.
 */
export function openProviderConnect(input: {
  dialog: ReturnType<typeof useDialog>
  server: ServerConnection.Any
  integration?: string
  onClose?: () => void
}) {
  void import("./dialog").then(({ DialogConnectProvider, useProviderConnectController }) => {
    const controller = useProviderConnectController()

    controller.select(input.integration)
    void input.dialog.show(
      () => (
        <SettingsServerDataScope server={input.server}>
          <DialogConnectProvider defaultLocation controller={controller} />
        </SettingsServerDataScope>
      ),
      input.onClose,
    )
  })
}
