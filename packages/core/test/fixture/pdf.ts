/**
 * A PDF of these parts with tables of where each stands: those of a second list come after the end of the first, as in
 * one that was changed later. The table is some bytes off about one that is `wrong`.
 */
export function listedPdf(lists: readonly (readonly string[])[], wrong?: number) {
  let [file, id, before] = ["%PDF-1.4\n", 1, ""]
  for (const parts of lists) {
    const first = id
    const places = parts.map((part) => {
      const place = file.length + (id === wrong ? 7 : 0)
      file += `${id++} 0 obj ${part} endobj\n`
      return `${String(place).padStart(10, "0")} 00000 n \n`
    })
    const table = file.length
    file += `xref\n${first} ${parts.length}\n${places.join("")}trailer << /Size ${id} /Root 1 0 R${before} >>\nstartxref\n${table}\n%%EOF\n`
    before = ` /Prev ${table}`
  }
  return Buffer.from(file)
}
