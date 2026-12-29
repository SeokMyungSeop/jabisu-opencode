export * as SkillCatalog from "./skill-catalog.js"

// 자비수's bundled skills as an office worker meets them: a Korean name, what each does, the words someone says when
// they need it, and whether it is on from the start. Every bundled skill is on when 자비수 is installed; one the user
// turned off stays installed but is not offered to the model, which suggests it when a request matches.

export interface Entry {
  readonly title: string
  readonly summary: string
  readonly keywords: readonly string[]
  readonly on: boolean
  /** The MCP server the skill works through, which is turned on and off with it. */
  readonly mcp?: string
}

export const ENTRIES: Readonly<Record<string, Entry>> = {
  // What 자비수 itself can do and what to do when it fails, from the same text as the printed manual.
  "jabisu-guide": {
    title: "자비수 설명서",
    summary: "자비수 쓰는 법과 안 될 때의 해결책을 설명서에서 찾아 알려 줘요",
    keywords: ["사용법", "설명서", "도움말", "어떻게 해", "안 돼", "오류", "설정", "업데이트"],
    on: true,
  },
  hwpx: {
    title: "한글 문서 만들기",
    summary: "한글(.hwpx) 공문을 서식에 맞춰 만들고, 한글 문서를 고치거나 .hwp를 .hwpx로 바꿔요",
    keywords: ["한글", "hwp", "hwpx", "공문", "기안문", "한글 변환"],
    on: true,
  },
  "admin-docs": {
    title: "행정 문서 양식",
    summary: "보고서·메모보고·회의록·출장결과보고·보도자료를 기관 양식의 한글 파일로 만들고 공문서 표기를 검사해요",
    keywords: [
      "보도자료",
      "결과보고",
      "출장보고",
      "메모보고",
      "회의록",
      "계획(안)",
      "보고서",
      "표기 검사",
      "공문서 작성법",
    ],
    on: true,
  },
  docx: {
    title: "워드 문서 만들기",
    summary: "워드(.docx) 문서를 만들거나 고쳐요",
    keywords: ["워드", "word", "docx", "문서"],
    on: true,
  },
  xlsx: {
    title: "엑셀 표 만들기",
    summary: "엑셀(.xlsx) 표를 서식·수식·차트와 함께 만들어요",
    keywords: ["엑셀", "excel", "표", "수식", "차트", "집계"],
    on: true,
  },
  pptx: {
    title: "발표 자료 만들기",
    summary: "파워포인트(.pptx) 발표 자료를 만들어요",
    keywords: ["파워포인트", "ppt", "발표", "슬라이드"],
    on: true,
  },
  "work-profile": {
    title: "내 업무 프로필",
    summary: "사무분장표로 내 업무 프로필을 만들고, 업무가 바뀌면 고쳐요",
    keywords: ["업무 프로필", "사무분장", "업무분장", "담당 업무", "인사이동"],
    on: true,
  },
  "work-card": {
    title: "업무 카드",
    summary: "업무 하나에 딸린 파일·되풀이되는 일·다음 할 일을 한 장으로 모으고, 그 업무를 다시 시작하게 도와요",
    keywords: ["업무 카드", "내 업무 한눈에", "업무 시작하자", "어디까지 했지", "무슨 일을 하고 있지"],
    on: true,
  },
  "craft-apps": {
    title: "Craft 앱으로 편집",
    summary: "PC에 깔린 Craft 앱으로 영상·소리·사진·PDF를 편집해요",
    keywords: ["영상", "동영상", "자막", "소리", "사진", "PDF 편집", "FilmCraft"],
    on: true,
  },
  // Hands research to subagents through the engine's subagent tool; guidance only, no scripts and no server.
  "research-helper": {
    title: "연구 도우미",
    summary:
      "연구·조사를 일꾼 여럿에게 나눠 맡기고, 숫자·인용·분석을 따로 다시 확인하고, 면담 녹취를 둘이 따로 분류해요",
    keywords: ["연구", "조사", "문헌", "일꾼", "나눠서", "반박", "검증", "다시 확인", "면담", "녹취", "질적 코딩"],
    on: true,
  },
  handoff: {
    title: "인수인계 정리",
    summary: "일을 멈출 때 다음 사람이 이어받을 정리 문서를 남겨요",
    keywords: ["인수인계", "이어받기", "정리 문서"],
    on: true,
  },
  "diagnosing-bugs": {
    title: "오류 원인 찾기",
    summary: "막히는 프로그램 오류를 재현·가설·확인 순서로 끝까지 추적해요",
    keywords: ["버그", "오류", "에러", "디버그"],
    on: true,
  },
  "grill-me": {
    title: "계획 캐묻기",
    summary: "만들기 전에 계획의 빈틈을 집요하게 질문해요",
    keywords: ["계획 검토", "빈틈", "캐묻기"],
    on: true,
  },
  grilling: {
    title: "결정 캐묻기",
    summary: "계획이나 결정을 하나씩 따져 묻고 확인해요",
    keywords: ["결정 검토", "따져 묻기"],
    on: true,
  },
  tdd: {
    title: "테스트 먼저 개발",
    summary: "프로그램을 만들 때 테스트를 먼저 쓰고 고쳐 나가요",
    keywords: ["테스트", "tdd", "개발"],
    on: true,
  },
  "codebase-design": {
    title: "코드 구조 설계",
    summary: "프로그램 코드를 테스트하기 좋은 구조로 설계해요",
    keywords: ["코드 설계", "구조", "리팩터링"],
    on: true,
  },
  // From Anthropic's skills (Apache-2.0, its LICENSE.txt beside it): plain guidance, no scripts and no network.
  "frontend-design": {
    title: "화면 디자인",
    summary: "웹 화면이나 앱 화면을 만들 때 뻔한 틀을 벗어난 디자인 방향을 잡아 줘요",
    keywords: ["화면 디자인", "웹 디자인", "UI", "홈페이지", "랜딩 페이지", "프런트엔드"],
    on: true,
  },
  // For fun, not work: it computes through the 명경 MCP server, which goes on and off with it.
  myungkyung: {
    title: "명경 사주풀이",
    summary: "생년월일시로 사주팔자 원국·오행·대운·올해 운을 계산하고 풀이해요",
    keywords: ["사주", "팔자", "운세", "사주풀이", "대운", "세운", "올해 운", "띠", "일주", "만세력"],
    on: true,
    mcp: "myungkyung",
  },
  // 자비수's own (명상, 2026-12-14): the model writes SVG and the svg_png tool draws it as a PNG with the PC's fonts.
  "admin-graphics": {
    title: "행정 그림 그리기",
    summary: "보고서·발표 자료에 넣을 절차도·조직도·연표·비교 그림을 한글이 정확한 그림(SVG·PNG)으로 그려요",
    keywords: ["도식", "그림으로 만들어", "조직도", "절차도", "흐름도", "연표", "인포그래픽", "체계도", "보고서 그림"],
    on: true,
  },
  // Draws through the Sketchy MCP server, which its own tool downloads once and turns on; so no 「MCP:」 here.
  "sketchy-explain": {
    title: "그려서 설명하기",
    summary: "설명을 손그림 그림과 단계별 넘겨 보기로 보여 줘요 (처음 한 번 그림 도구 내려받기)",
    keywords: ["그림으로 설명", "그려서 설명", "단계별로 설명", "도식", "흐름도", "구조도", "손그림", "다이어그램"],
    on: true,
  },
}

/** Whether a bundled skill is on: the user's choice, else its default; a skill the catalog lacks is on. */
export const isOn = (name: string, chosen: Readonly<Record<string, boolean>>) =>
  chosen[name] ?? ENTRIES[name]?.on ?? true

/** The instructions that tell the model which bundled skills are off and how to offer them. */
export function offered(names: readonly string[]) {
  if (names.length === 0) return undefined

  return [
    "# 꺼 둔 기본 스킬 (자비수)",
    "",
    "아래 스킬은 설치돼 있지만 꺼져 있다. 사용자의 요청이 그중 하나의 일(괄호 안 낱말)에 해당하면, 파일을 찾거나 다른 방법으로 일을 시작하기 전에 먼저 question 도구로 켤지 묻는다(선택지: 이번 대화만 켜기 / 항상 켜기 / 괜찮아요). 한 대화에서 같은 스킬은 한 번만 묻는다. 이번 대화만이면 skill 도구로 그 ID를 불러 쓰고, 항상 켜기면 skill_turn_on 도구로 켠 뒤 불러 쓴다.",
    "「MCP:」가 붙은 스킬은 그 MCP 서버의 도구로 일한다. 켜기를 고르면 skill 도구로 부르기 전에 mcp_turn_on 도구로 그 서버도 켠다(항상 켜기면 always: true). 서버를 켤지 다시 묻지 않는다.",
    "",
    ...names.map((name) => {
      const entry = ENTRIES[name]

      if (!entry) return `- ${name}`
      return `- ${name}: ${entry.summary} (${entry.keywords.join(", ")})${entry.mcp ? ` MCP: ${entry.mcp}` : ""}`
    }),
  ].join("\n")
}
