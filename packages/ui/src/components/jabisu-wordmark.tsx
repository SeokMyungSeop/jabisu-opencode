import { createUniqueId, For, Show, type ComponentProps } from "solid-js"
import mark from "../assets/jabisu-mark.svg"

/** Whether this build is 자비수(諮備秀), the jabisu redistribution, which shows its own name where OpenCode's goes. */
export const JABISU = import.meta.env.VITE_OPENCODE_CHANNEL === "jabisu"

// "자비수" as 명상 settled it on 2026-12-26, 48 units tall, signed by its developer at the lower right.
// The view box keeps the logo's 234-unit width and centres the name with its signature.
const viewBox = "-18 0 234 48"

const glyphs = [
  "M0 0H30V6H18V15H21V21H24V27H27V30H30V36H24V33H21V30H18V22.5H12V30H9V33H6V36H0V30H3V27H6V21H9V15H12V6H0ZM36 0H42V18H48V24H42V48H36Z",
  "M54 0H60V12H72V0H78V36H54ZM84 0H90V48H84ZM60 18V30H72V18Z",
  "M114 0H120V6H123V9H126V12H129V15H132V18H138V24H129V21H126V18H123V15H120V12H114V15H111V18H108V21H105V24H96V18H102V15H105V12H108V9H111V6H114ZM96 30H138V36H120V48H114V36H96Z",
]

// The lower half of ㅂ's counter, in the jade of the mark's dots.
const cell = "M60 24H72V30H60Z"

// The logo's own colours in light and dark; the sweep over the new session's logo sets its own.
const ink = "fill-(--jabisu-ink,#0F3A2C) [[data-color-scheme=dark]_&]:fill-(--jabisu-ink,#F3EFE4)"
const jade = "fill-(--jabisu-jade,#4E9A7C) [[data-color-scheme=dark]_&]:fill-(--jabisu-jade,#9FD3B9)"

// The signature is set in the app's font, about a fifth of the name's height, on its baseline.
const Signature = (props: { class?: string; fill?: string }) => (
  <text x="145" y="47" font-size="9" font-weight="600" class={props.class} fill={props.fill}>
    개발자 : 명상
  </text>
)

/** The mark: a brush drawing a circle that thins into a line, joins the dots, and leaves the circle. */
export const JabisuMark = (props: { class?: string }) => (
  <img data-component="jabisu-mark" src={mark} alt="" draggable={false} class={`object-contain ${props.class ?? ""}`} />
)

export const JabisuLogo = (props: { class?: string }) => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={viewBox}
      fill="none"
      classList={{ [props.class ?? ""]: !!props.class }}
    >
      <path d={cell} class={jade} />
      <For each={glyphs}>{(d) => <path d={d} class={ink} />}</For>
      <Signature class={ink} />
    </svg>
  )
}

/** The Wordmark's 자비수 counterpart, with the same muted, fading and outline-drawing options. */
export function JabisuWordmark(
  props: Pick<ComponentProps<"svg">, "class"> & { fade?: boolean; muted?: boolean; outline?: boolean },
) {
  const mask = createUniqueId()
  const maskGradient = createUniqueId()

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={viewBox}
      fill="none"
      classList={{
        [props.class ?? ""]: !!props.class,
        "overflow-visible [&_path]:[vector-effect:non-scaling-stroke]": props.outline,
      }}
    >
      <g opacity={props.muted === false ? 1 : 0.6} class="[[data-color-scheme=dark]_&]:opacity-100">
        <g mask={props.fade === false ? undefined : `url(#${mask})`}>
          <g
            opacity={props.muted === false ? 1 : 0.16 * 0.7}
            fill={props.outline ? "none" : "currentColor"}
            stroke={props.outline ? "currentColor" : undefined}
            stroke-width={props.outline ? 1 : undefined}
          >
            <For each={glyphs}>{(d) => <path pathLength={props.outline ? 1 : undefined} d={d} />}</For>
          </g>
        </g>
        {/* Outside the fade, which would hide text this low; the outline drawing has no filled text to draw. */}
        <Show when={!props.outline}>
          <g opacity={props.muted === false ? 1 : 0.16 * 0.7}>
            <Signature fill="currentColor" />
          </g>
        </Show>
      </g>
      <defs>
        <mask id={mask} style="mask-type:alpha" maskUnits="userSpaceOnUse" x="-18" y="0" width="234" height="48">
          <rect x="-18" width="234" height="48" fill={`url(#${maskGradient})`} />
        </mask>
        <linearGradient id={maskGradient} x1="99" y1="25" x2="99" y2="48" gradientUnits="userSpaceOnUse">
          <stop stop-color="white" stop-opacity="0.7" />
          <stop offset="1" stop-color="white" stop-opacity="0" />
        </linearGradient>
      </defs>
    </svg>
  )
}
