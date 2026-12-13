import type { useDialog } from "@opencode/ui/context/dialog"

/**
 * Opens the connect dialog at the server's default Location: on one integration's sign-in when `integration` names
 * it, otherwise on the list of every provider. `onClose` runs when the dialog goes away, connected or not.
 */
export function openProviderConnect(dialog: ReturnType<typeof useDialog>, integration?: string, onClose?: () => void) {
  void import("./dialog").then(({ DialogConnectProvider, useProviderConnectController }) => {
    const controller = useProviderConnectController()

    controller.select(integration)
    void dialog.show(() => <DialogConnectProvider defaultLocation controller={controller} />, onClose)
  })
}
