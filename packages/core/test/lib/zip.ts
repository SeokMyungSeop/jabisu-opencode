/** An archive of empty files, by hand: only the list at its end is looked at. */
export const zip = (...names: string[]) => {
  const list = names.map((name) => {
    const said = Buffer.from(name)
    const head = Buffer.alloc(46)
    head.writeUInt32LE(0x02014b50, 0)
    head.writeUInt16LE(said.length, 28)
    return Buffer.concat([head, said])
  })
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(names.length, 10)
  end.writeUInt32LE(0, 16)
  return Buffer.concat([...list, end])
}
