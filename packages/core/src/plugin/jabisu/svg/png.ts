export * as SvgPng from "./png.js"

import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { initWasm, Resvg } from "@resvg/resvg-wasm"
import resvgWasm from "#resvg-wasm"

// 「행정 그림 그리기」 (명상, 2026-12-14): the model draws by writing SVG, as Claude does, so Hangul comes out exactly as
// written; a 한글 document takes the drawing as a PNG, which every version of 한글 shows the same. This turns an SVG
// into that PNG on this PC, with no browser and nothing sent anywhere: resvg (MPL-2.0, `@resvg/resvg-wasm`) draws it
// with the Korean fonts already on the PC, which are read, never copied or shipped.

/** Pixels per inch written into the PNG, so 한글 and PowerPoint place it at print size. */
export const DPI = 300
/** The width a drawing gets when none is asked: a full A4 text width at {@link DPI}. */
export const WIDTH = 2000
/** The widest drawing made, which keeps one PNG within what a document needs and memory allows. */
export const MAX_WIDTH = 6000
/** The most pixels one drawing may have (6000 × 6000): a very tall viewBox would otherwise take gigabytes. */
export const MAX_PIXELS = 36_000_000

/** Korean (and fallback) font files looked for on each system, in the order families are preferred. */
const FONTS: Record<string, readonly string[]> = {
  win32: [
    "malgun.ttf",
    "malgunbd.ttf",
    "malgunsl.ttf",
    "HANDotum.ttf",
    "HANDotumB.ttf",
    "HANBatang.ttf",
    "HANBatangB.ttf",
    "NanumGothic.ttf",
    "NanumGothicBold.ttf",
    "NanumMyeongjo.ttf",
    "NotoSansKR-VF.ttf",
    "NotoSerifKR-VF.ttf",
    "gulim.ttc",
    "batang.ttc",
    "arial.ttf",
    "arialbd.ttf",
    "seguisym.ttf",
  ],
  darwin: [
    "/System/Library/Fonts/AppleSDGothicNeo.ttc",
    "/System/Library/Fonts/Supplemental/AppleMyungjo.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
  ],
  linux: [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/truetype/nanum/NanumGothic.ttf",
    "/usr/share/fonts/truetype/nanum/NanumMyeongjo.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  ],
}

const FAMILY: Record<string, { readonly sans: string; readonly serif: string }> = {
  win32: { sans: "Malgun Gothic", serif: "Batang" },
  darwin: { sans: "Apple SD Gothic Neo", serif: "AppleMyungjo" },
  linux: { sans: "Noto Sans CJK KR", serif: "NanumMyeongjo" },
}

/** Where a font file named in {@link FONTS} is on this PC: Windows names are looked for in both font folders. */
function places(name: string, env: NodeJS.ProcessEnv = process.env) {
  if (path.isAbsolute(name)) return [name]
  const windows = env.WINDIR ?? env.SystemRoot ?? "C:\\Windows"
  const own = env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, "Microsoft", "Windows", "Fonts", name)] : []
  return [path.join(windows, "Fonts", name), ...own]
}

let ready: Promise<void> | undefined
let fonts: Promise<{ readonly buffers: Uint8Array[]; readonly names: string[] }> | undefined

/** Loads the renderer once per process. */
function start() {
  // The compiled CLI embeds the wasm at an absolute path; a source run gets it relative to this module.
  const file = path.isAbsolute(resvgWasm) ? resvgWasm : fileURLToPath(new URL(resvgWasm, import.meta.url))
  // A failed start is not kept, so the next drawing tries again.
  ready ??= readFile(file)
    .then((bytes) => initWasm(bytes))
    .catch((error: unknown) => {
      ready = undefined
      throw error
    })
  return ready
}

/** Reads the PC's Korean fonts once per process; a font the PC lacks is left out. */
function load(platform: string = process.platform) {
  fonts ??= Promise.all(
    (FONTS[platform] ?? FONTS.linux ?? []).map(async (name) => {
      for (const file of places(name)) {
        const bytes = await readFile(file).catch(() => undefined)
        if (bytes) return { name: path.basename(file), bytes: new Uint8Array(bytes) }
      }
      return undefined
    }),
  ).then((found) => {
    const present = found.filter((each) => each !== undefined)
    return { buffers: present.map((each) => each.bytes), names: present.map((each) => each.name) }
  })
  return fonts
}

/** Something in the drawing that may not come out as meant, in words for the model to act on. */
export type Warning = string

/**
 * What in an SVG's text may not draw the same in 한글 or in this renderer: a style sheet or CSS variable, an HTML
 * island, a web font or a picture from the internet. Checked on the text, before drawing.
 */
export function cautions(svg: string): Warning[] {
  const found: Warning[] = []
  if (/<style[\s/>]/i.test(svg) || /var\(--/.test(svg))
    found.push(
      "Uses a <style> block or CSS variables: put colors and fonts in attributes (fill=, font-family=) instead, which older 한글 versions read too.",
    )
  if (/<foreignObject[\s/>]/i.test(svg))
    found.push("Uses <foreignObject>, which is not drawn: write the text as <text> elements.")
  if (/@import|@font-face|url\(\s*["']?https?:/i.test(svg))
    found.push("Loads a web font or style from the internet, which is not used: name fonts on this PC (맑은 고딕).")
  if (/<image[^>]+href\s*=\s*["']https?:/i.test(svg))
    found.push("Links a picture on the internet, which is not drawn: leave it out or draw it.")
  if (!/font-family/i.test(svg) && /<text[\s/>]/i.test(svg))
    found.push(
      "Names no font: set font-family on the root <svg>, such as font-family=\"'Malgun Gothic', '맑은 고딕', sans-serif\".",
    )
  return found
}

export type Drawn = {
  readonly png: Uint8Array
  readonly width: number
  readonly height: number
  readonly warnings: readonly Warning[]
  /** The font files the drawing could use. */
  readonly fonts: readonly string[]
}

/**
 * Draws an SVG as a PNG `width` pixels wide (the height follows the drawing's own proportions), with the PC's Korean
 * fonts, on white, at {@link DPI}. Warns where the drawing reaches past its own edges, which usually means text that
 * did not fit.
 */
export async function draw(svg: string, width: number = WIDTH, platform: string = process.platform): Promise<Drawn> {
  await start()
  const { buffers, names } = await load(platform)
  const family = FAMILY[platform] ?? FAMILY.linux ?? { sans: "sans-serif", serif: "serif" }
  const warnings = cautions(svg)
  if (buffers.length === 0) warnings.push("No Korean font was found on this PC, so Hangul may not show.")
  const wide = Math.max(1, Math.min(Math.round(width), MAX_WIDTH))
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: wide },
    background: "white",
    font: {
      fontBuffers: buffers,
      defaultFontFamily: family.sans,
      sansSerifFamily: family.sans,
      serifFamily: family.serif,
    },
  })
  try {
    // The drawing's own size, in the units its boxes are measured in; the PNG is that scaled to `wide`.
    const canvas = { width: resvg.width, height: resvg.height }
    const tall = Math.ceil((canvas.height * wide) / Math.max(canvas.width, 1))
    if (wide * tall > MAX_PIXELS)
      throw new Error(
        `The drawing would be ${wide}×${tall} pixels, more than ${MAX_PIXELS} in all: lower the viewBox height or split the drawing.`,
      )
    // The whole drawing's extent; the inner box stops at the edges and would hide what runs past them.
    const inner = resvg.getBBox()
    if (inner) {
      // A frame's stroke on the edge reaches past it by half its width; that is not text running out.
      const slack = Math.max(2, Math.min(canvas.width, canvas.height) * 0.01)
      const outside =
        inner.x < -slack ||
        inner.y < -slack ||
        inner.x + inner.width > canvas.width + slack ||
        inner.y + inner.height > canvas.height + slack
      inner.free()
      if (outside)
        warnings.push(
          "Something reaches past the drawing's edges, usually text longer than its box: shorten it, break it into lines (<tspan>), or widen the box and the viewBox.",
        )
    }
    if (resvg.imagesToResolve().length > 0)
      warnings.push("Links pictures that are not drawn: embed them as data or leave them out.")
    const image = resvg.render()
    try {
      return { png: withDpi(image.asPng(), DPI), width: image.width, height: image.height, warnings, fonts: names }
    } finally {
      image.free()
    }
  } finally {
    resvg.free()
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array) {
  let c = 0xffffffff
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/**
 * The PNG with its resolution recorded (a `pHYs` chunk right after `IHDR`, replacing one already there), so documents
 * place it at print size. Bytes that are not a PNG come back unchanged.
 */
export function withDpi(png: Uint8Array, dpi: number): Uint8Array {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]
  if (png.length < 33 || signature.some((byte, index) => png[index] !== byte)) return png
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const ihdrEnd = 8 + 8 + view.getUint32(8) + 4
  const perMetre = Math.round(dpi / 0.0254)
  const chunk = new Uint8Array(21)
  const chunkView = new DataView(chunk.buffer)
  chunkView.setUint32(0, 9)
  chunk.set([0x70, 0x48, 0x59, 0x73], 4)
  chunkView.setUint32(8, perMetre)
  chunkView.setUint32(12, perMetre)
  chunk[16] = 1
  chunkView.setUint32(17, crc32(chunk.subarray(4, 17)))
  // Every chunk after IHDR, without an earlier pHYs.
  const rest: Uint8Array[] = []
  let at = ihdrEnd
  while (at + 8 <= png.length) {
    const length = view.getUint32(at)
    const end = at + 12 + length
    if (end > png.length) return png
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8))
    if (type !== "pHYs") rest.push(png.subarray(at, end))
    at = end
  }
  const parts = [png.subarray(0, ihdrEnd), chunk, ...rest]
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
