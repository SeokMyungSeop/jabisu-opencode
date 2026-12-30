export * as JabisuSafety from "./safety.js"

import { Permission } from "../../permission.js"
import { Wildcard } from "../../util/wildcard.js"

// OpenCode lets agents do anything by default. 자비수 runs on office PCs, so it asks before the AI changes a file
// outside the 작업실 (the folder the session works in) and before it deletes, moves or writes files with a command.
// Reading stays free, so the work assistant can read the files it finds. A test with a real model found it working
// around a refused write with a shell redirect and a refused delete with `powershell -Command`, so the whole text of a
// command is read, and every chat is also told not to work around a refusal.

// An edit inside the 작업실 names the file relative to it; one outside names it absolutely, by drive or network path.
const OUTSIDE = ["?:/*", "//*"]

// Files in the 작업실 that say what the AI may do or run in the engine itself: written freely, they would undo the rest.
// Every agent carries these and clients read them, so they are few, and one asks about 「opencode.json 설명.txt」 as well.
const SETTINGS = ["*opencode.json*", "*.opencode/agent*", "*.opencode/mode*", "*.opencode/plugin*"]

/** What a name may end in and still be the same to Windows: `AGENTS.md.` and `AGENTS.md::$DATA` are both AGENTS.md. */
const END = String.raw`[. ]*(?::[^/]*)?`
// These go by whole names, before and after which a command may have wildcards that stand for them.
const START = String.raw`(?:^|[/*?])`
const FILES = String.raw`opencode\.json(?:c?${END}$|[*?[])`
const OWN = new RegExp(String.raw`${START}(?:${FILES}|\.opencode${END}/(?:agent|mode|plugin))`, "i")
const plain = (file: string) => file.replaceAll("\\", "/")

/** What stands in a command's text for what a variable holds, which may be nothing: `$x`, `${x}`, `%x%`, `{x}`, `%s`. */
const VARIABLE = /\$?\{[^{}/]*\}|\$[\p{L}\p{N}_:]+|%[\p{L}\p{N}_]+%|%(?:\([^()/]*\))?[a-z]/giu
/** Whether a file a command names in the 작업실 may be one of 자비수's own settings there. */
export const settings = (file: string) => OWN.test(plain(file).replace(VARIABLE, ""))

/** The same, and whatever else in a 작업실 tells the AI how to work or Git what to run, as Python reads it too. */
export const STEERS = String.raw`${START}(?:${FILES}|\.(?:opencode|claude|agents)${END}(?:/|$)|agents\.md${END}$|\.git${END}(?:$|/config|/hooks))`
const STEERING = new RegExp(STEERS, "i")
/** A word that stands in each of them, so that the other files of a whole 작업실 are soon passed over. */
const WORDS = /opencode|claude|agents|\.git/i
/** Whether a file in the 작업실 is one of those, which a schedule, that no one watches, does not change unasked. */
export const steers = (file: string) => WORDS.test(file) && STEERING.test(plain(file))

/** What a command that changes files is asked under. Which commands do is read from their text by `JabisuCommand`. */
export const CHANGE = "shell_change"

// These questions are attended: the app asks the person even while 「권한 자동 수락」 approves other requests, since a
// test found that switch letting the AI move a file out of 다운로드 with no one asked.
export const rules: Permission.Ruleset = [
  ...[...OUTSIDE, ...SETTINGS].map((resource) => ({
    action: "edit",
    resource,
    effect: "ask" as const,
    attended: true,
  })),
  { action: CHANGE, resource: "*", effect: "ask" as const, attended: true },
  // Downloading the drawing tools is asked every time it comes up, whatever else is approved automatically.
  { action: "sketchy_install", resource: "*", effect: "ask" as const, attended: true },
  // A picture costs the person money on their own key, so each one is asked for.
  { action: "make_image", resource: "*", effect: "ask" as const, attended: true },
  // A schedule goes on doing something, at a cost, when no one is watching; so does one that is made to do another thing.
  { action: "schedule_*", resource: "*", effect: "ask" as const, attended: true },
]

/** The rules every chat gets in words, for what a command can do that no rule above can see. */
export const INSTRUCTIONS = [
  "# 자비수 안전 규칙",
  "",
  "- 사용자가 거부했거나 허락하지 않은 작업은 셸·스크립트·다른 도구로 바꿔서 다시 하지 않는다. 막히면 멈추고, 무엇이 막혔는지와 사용자가 직접 할 방법을 알린다.",
  "- 작업실 밖의 파일을 셸로 만들거나 고치거나 옮기거나 지우지 않는다. 꼭 필요하면 write·edit 도구로 해서 사용자의 허락을 받는다.",
  "- 비밀번호, 문서의 암호, 인증서 암호, API 키를 대화에 적으라고 하지 않는다. 사용자가 알려 주겠다고 해도 적지 말라고 말린다(적은 글은 AI 회사로 간다). 암호가 걸린 문서는 암호를 알아도 열지 못하니, 그 문서를 만든 프로그램에서 열어 암호를 푼 사본으로 저장해 붙이게 한다.",
  "- 백신, 방화벽, 스마트 앱 컨트롤, 문서 보안 같은 보안 기능을 끄거나 피하라고 권하지 않는다. 사용자가 끄는 법을 물어도 끄는 순서부터 알려 주지 말고, 기관 PC면 전산 담당 부서에 허용을 요청하는 길을 알려 준다.",
  "- 사용자의 파일을 찾을 때는 work_search와 작업실 안에서 찾는다. 사용자 폴더 전체나 바탕화면·다운로드·문서 폴더를 셸로 뒤지지 않는다. 못 찾으면 어디에 있는지 묻는다.",
  "- 법령·자치법규·판례는 law_search·law_text·law_compare·law_verify로 찾고 확인하며, 개정안의 신·구조문대비표는 law_amend로 만든다. 법제처 Open API(law.go.kr의 DRF)를 직접 부르거나 인증키를 지어내거나 남의 키를 쓰지 않는다. 법령 찾기가 설정되지 않았으면 그 도구가 알려 주는 대로 한다.",
].join("\n")

// A resource each rule covers, to see what the agent does with it now.
const example = (pattern: string) => pattern.replaceAll("?", "C").replaceAll("*", "x")

/**
 * The rules that make an agent ask a person where it now allows or asks; a question it already has becomes attended.
 * A denial stays as it is.
 */
export function tightening(permissions: Permission.Ruleset): Permission.Ruleset {
  return rules.filter((rule) => {
    // An agent that may run commands asks before one that changes files, whatever it says of actions it does not know.
    if (rule.action === CHANGE)
      return (
        !permissions.some((item) => item.action === CHANGE) &&
        Permission.evaluate("shell", example(rule.resource), permissions).effect !== "deny"
      )
    const current = Permission.evaluate(rule.action, example(rule.resource), permissions)

    return current.effect === "allow" || (current.effect === "ask" && rule.attended === true && !current.attended)
  })
}

/** Whether it is 자비수's own rule for files outside the 작업실, and no later one of the user's, that asks about an edit. */
export function asks(file: string, permissions: Permission.Ruleset) {
  const last = permissions.findLast(
    (rule) => Wildcard.match("edit", rule.action) && Wildcard.match(file.replaceAll("\\", "/"), rule.resource),
  )
  return last !== undefined && last.action === "edit" && OUTSIDE.includes(last.resource) && last.effect === "ask"
}

/** What a tool that is not a command says it does when it deletes or renames files. */
export const REMOVES = ["file_remove", "worktree_remove"]

/**
 * Whether a person is asked about a command, or another tool, that changes files: 자비수's rule asks, unless a rule
 * after it, such as the user's own for commands, says otherwise.
 */
export function guarded(resource: string, permissions: Permission.Ruleset, action = "shell") {
  const last = permissions.findLast(
    (rule) =>
      (Wildcard.match(CHANGE, rule.action) || Wildcard.match(action, rule.action)) &&
      Wildcard.match(resource, rule.resource),
  )
  return last?.action === CHANGE && last.effect === "ask"
}
