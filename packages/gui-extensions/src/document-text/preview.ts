/**
 * Lays out converted document text for the Markdown renderer. The converter writes one paragraph per line, which
 * Markdown would join, so every line but a table row ends its paragraph, and leading indentation stays visible instead
 * of turning a line into a code block. List items keep their indentation, which nests them. The converter marks those
 * with a dash, so a number is one the document says: as a list Markdown would count on from the first by itself, and draw
 * the parts of "2026. 1. 2." over each other as three lists, one in the other.
 */
export function previewMarkdown(text: string) {
  const lines = text.split("\n")

  return lines
    .map((line, index) => {
      const said = line.replace(/^(\s*(?:[-*+]\s+)*\d+)([.)])(?=\s|$)/, "$1\\$2")

      const kept = /^\s*[-*+]\s/.test(said)
        ? said
        : said.replace(/^[\t ]+/, (indent) => " ".repeat(indent.replace(/\t/g, "    ").length))

      return line.startsWith("|") && lines[index + 1]?.startsWith("|") ? kept : `${kept}\n`
    })
    .join("\n")
}
