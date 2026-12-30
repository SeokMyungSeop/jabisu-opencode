/**
 * A found folder's own name. A messenger's folder has the same one in the Documents that OneDrive moved as in the one it
 * was moved from, and a person may have an OneDrive of the office beside their own, so the OneDrive is named as well.
 */
export const called = (folder: string) => {
  const drive = /[\\/](OneDrive[^\\/]*)[\\/]/i.exec(folder)?.[1]
  const name = folder.split(/[\\/]/).findLast(Boolean) ?? folder

  return drive ? `${name} · ${drive}` : name
}
