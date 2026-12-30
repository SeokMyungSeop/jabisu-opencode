// What 자비수 shows once after an update: its own releases, kept in the app so nothing is fetched. Newest first; one
// entry per release, each item a page of the What's New dialog.

export type JabisuHighlight = { readonly title: string; readonly description: string }

export const JABISU_HIGHLIGHTS: readonly { readonly version: string; readonly items: readonly JabisuHighlight[] }[] = [
  {
    version: "1.7.1",
    items: [
      {
        title: "예약마다 일할 AI를 골라요",
        description:
          "정한 시간에 자비수가 알아서 일하는 「예약」에서, 만들거나 고칠 때 「쓸 AI」를 고를 수 있어요. 간단한 정리는 저렴한 AI에, 중요한 보고서는 더 똑똑한 AI에 맡겨 보세요. 고르지 않으면 전처럼 마지막으로 대화한 AI가 해요. 목록에 없는 AI는 그 AI로 새 대화를 한 번 하면 나와요.",
      },
      {
        title: "엑셀과 PDF를 더 정확히 읽어요",
        description:
          "엑셀의 「2026-07-01(수)」, 「2026. 7. 1.」, 「1,000원」을 보이는 대로 읽어요. 전에는 요일이나 날짜가 다른 글자나 숫자로 읽힐 때가 있었어요. 글꼴이 들어 있지 않은 한글 PDF와 신청서의 체크 표시도 읽고, 긴 문서에서 몇 건인지 물으면 프로그램으로 세서 답해요. 업데이트한 뒤 처음에는 업무 비서 폴더의 PDF와 엑셀을 한 번 다시 읽느라 잠깐씩 느릴 수 있어요.",
      },
      {
        title: "무료 모델은 1월까지예요",
        description:
          "「자비수 무료 모델」은 2027년 1월 31일까지만 쓸 수 있어요. 2월 1일부터도 이어서 쓰려면 「자비수 계정」으로 로그인하거나 내 OpenRouter 키를 연결해 주세요. 1.6.9에서 바로 올라왔다면 「집현전」 메뉴가 없어진 것도 보일 거예요. 만들어 둔 집현전은 왼쪽 목록에 작업실로 있고, 자료와 대화는 그대로예요.",
      },
    ],
  },
  {
    version: "1.7.0",
    items: [
      {
        title: "정한 시간에 알아서 일해요",
        description:
          "「매주 월요일 9시에 새로 온 문서를 표로 정리해 줘」라고 말하면, 언제 무엇을 할지 보여 주는 카드가 나와요. 「예약하기」를 누르면 그 시간에 자비수가 새 대화를 열어 일하고, 끝나면 알려 줘요. 왼쪽 목록의 「예약」에는 업무 일지, 아침 브리핑, 주간 업무 보고 틀이 준비돼 있어요. 할 때마다 요금이 들고, 자비수가 켜져 있거나 뒤에서 기다릴 때 돌아요. 기한만 알려 주는 「알려 주기」는 요금이 없어요.",
      },
      {
        title: "쓰는 법을 그냥 물어보세요",
        description:
          "「예약은 어떻게 해?」, 「크레딧 부족이래」, 「글자가 너무 작아」처럼 물으면, 앱에 들어 있는 설명서에서 찾아 누를 순서대로 알려 줘요. 왼쪽 아래에 「도움말」이 생겼고, 그 안의 「안 될 때」는 AI가 연결되지 않았을 때도 볼 수 있어요.",
      },
      {
        title: "시킨 곳만 고치고, 틀린 곳은 알려 줘요",
        description:
          "맞춤법만 봐 달라고 하면 문장은 그대로 둬요. 고치다가 안 맞는 합계나 날짜와 다른 요일을 보면, 고치지 않고 답 끝의 「살펴볼 곳」에 적어 줘요. 해마다 쓰는 안내문이나 계획서는 지난번 것을 먼저 찾아 그 틀을 따라요.",
      },
      {
        title: "문서를 더 꼼꼼히 읽어요",
        description:
          "워드의 체크 표시·각주·머리말·메모, 차트의 숫자, 엑셀 메모, PDF 양식에 채운 값까지 읽어요. 엑셀에서 저장한 옛 한글 CSV도 글자가 깨지지 않고, 일부가 망가진 파일은 읽을 수 있는 데까지 읽어요.",
      },
      {
        title: "집현전 메뉴를 뺐고, 무료 모델은 1월까지예요",
        description:
          "전에 만든 집현전은 왼쪽 목록에 작업실로 나와요. 자료와 대화는 그대로이고, 거기서 물으면 전처럼 자료에서 찾아 답해요. 새 대화 화면의 「업무」에는 「할 일 뽑기」, 「문서 견주기」, 「숫자 맞추기」가 생겼어요. 「자비수 무료 모델」은 2027년 1월 31일까지만 쓸 수 있으니, 그 전에 「자비수 계정」으로 로그인하거나 내 키를 연결해 주세요.",
      },
    ],
  },
  {
    // People coming from 1.6.1 see these five pages only, so the last one tells what 1.6.2 changed under their hands.
    version: "1.6.9",
    items: [
      {
        title: "어디서든 자비수에게 맡겨요",
        description:
          "탐색기에서 파일이나 폴더를 오른쪽 클릭하고 「자비수에게 맡기기」를 누르면, 그 파일이 붙은 새 작업실이 열려요. 윈도우 11에서는 「더 많은 옵션 표시」 안에 있어요. 다른 프로그램을 쓰다가 Ctrl+Alt+J를 눌러도 자비수가 바로 나와요.",
      },
      {
        title: "개인정보를 가려서 보내요",
        description:
          "주민등록번호, 전화번호, 계좌 번호, 비밀 키 같은 것이 보이면 AI에게 보내기 전에 가릴지 물어요. 살피는 일은 이 PC 안에서만 해요. 이름처럼 못 찾는 것도 있고 붙인 파일 속은 살피지 않으니, 중요한 자료는 직접 확인해 주세요.",
      },
      {
        title: "말로 시켜 포스터와 삽화를 만들어요",
        description:
          "「주민 설명회 포스터를 그려 줘」처럼 말하면 그림을 만들어 작업실에 저장해요. 내 OpenRouter 키가 있어야 하고, 한 장에 약 60원이 들어서 만들 때마다 먼저 물어요. 숫자와 긴 글이 정확해야 하는 도표는 전처럼 돈 없이 그려요.",
      },
      {
        title: "업무마다 한 장, 업무 카드",
        description:
          "「내 업무를 한눈에 보여 줘」라고 하면 업무마다 딸린 파일, 달마다 되풀이되는 문서, 업무분장에 없는데 자꾸 나오는 일을 찾아 줘요. 새 대화 화면의 단추도 「일상」과 「업무」로 나뉘어, 문서 쉽게 읽기나 신청서 채우기도 바로 시작해요.",
      },
      {
        title: "로고가 바뀌고, 무료 모델은 1월까지예요",
        description:
          "아이콘이 고양이에서 초록 바탕의 붓 그림으로 바뀌었어요. OpenCode가 주던 무료 모델은 뺐고, 「자비수 무료 모델」도 2027년 1월 31일까지만 쓸 수 있어요. 그 뒤에는 「자비수 계정」으로 로그인하거나 내 키를 연결해 주세요. 파일을 지우거나 작업실 밖에 쓰는 일은 전보다 꼼꼼히 물어요. 로그아웃은 「설정 › 계정」에도 있어요.",
      },
    ],
  },
  {
    version: "1.6.2",
    items: [
      {
        title: "어디서나 자비수를 불러요",
        description:
          "다른 프로그램을 쓰다가 Ctrl+Alt+J를 누르면 자비수가 바로 앞에 나와요. 한 번 더 누르면 다시 들어가요. 시계 옆 아이콘으로도 열 수 있어요. 창을 닫아도 뒤에서 기다리기, 윈도우를 켤 때 준비하기는 「설정 › 환경 설정 › 자비수 바로 부르기」에서 켜요.",
      },
      {
        title: "막아 둔 주소와 파일 지우기를 더 꼼꼼히 살펴요",
        description:
          "파일을 지우거나 옮기는 명령과 작업실 밖에 쓰는 명령을 전보다 정확히 알아보고, 「항상 허용」 없이 매번 물어봐요. 찾기나 표로 내보내기처럼 작업실 안에서 하는 평범한 일은 덜 물어요. 웹 주소를 막는 규칙을 정해 두었다면, AI가 짠 코드가 인터넷에 접속할 때와 다른 주소로 넘어갈 때도 그 규칙을 지켜요. 다만 AI가 할 수 있는 모든 방법을 알아보지는 못하니, 중요한 파일은 따로 복사해 두세요.",
      },
      {
        title: "한글 파일 이름이 깨지지 않아요",
        description:
          "AI가 명령으로 파일을 살필 때 한글 이름과 결과가 깨져 엉뚱한 파일로 알던 것을 고쳤어요. 허락을 묻는 창에도 무엇을 하려는 일인지 우리말로 적혀요.",
      },
      {
        title: "아이콘과 로고가 바뀌었어요",
        description:
          "바탕화면과 작업표시줄의 자비수 아이콘이 고양이에서 초록 바탕의 붓 그림으로 바뀌었어요. 붓은 사람의 생각을, 이어진 점은 물으면 갖춰서 답하는 자비수를 뜻해요. 쓰는 법은 그대로예요.",
      },
      {
        title: "OpenCode 무료 모델은 뺐어요",
        description:
          "원작 OpenCode가 주는 무료 모델은 이제 목록에 나오지 않아요. 키 없이 쓰려면 「자비수 계정」으로 로그인하거나 「자비수 무료 LLM 콘솔」을 고르세요. 전에 나눈 대화는 그대로 있고, 입력창 아래에서 다른 모델을 고르면 이어서 쓸 수 있어요.",
      },
    ],
  },
  {
    version: "1.6.1",
    items: [
      {
        title: "보고서에 넣을 그림을 정확하게",
        description:
          "「민원 처리 절차를 보고서에 넣을 그림으로 만들어 줘」처럼 말하면 절차도·조직도·연표·비교 그림을 그려요. 한글 글자가 쓴 그대로 나오고, 한글·파워포인트에 넣을 PNG가 작업실의 「그림」 폴더에 함께 남아요. 인터넷으로 아무것도 보내지 않아요.",
      },
      {
        title: "「보관됨」은 이제 「내 클라우드」",
        description:
          "계정에 올라간 대화를 「내 클라우드」라고 불러요. 왼쪽 목록의 단추도 「전체 · 내 클라우드 · 이 PC만」으로 바뀌었어요.",
      },
      {
        title: "사무실 PC는 고른 작업실만 올려요",
        description:
          "사무실 PC의 작업실은 저절로 올라가지 않아요. 올리고 싶은 작업실의 ⋯ 메뉴에서 「내 클라우드로 이동」을 누르면, 대화마다 먼저 살펴본 결과를 보여 주고 확인을 받은 뒤 고른 대화만 올려요. 그 뒤 그 작업실에서 쓰는 대화는 같은 기준으로 살펴보고 따라 올라가요.",
      },
      {
        title: "PC 이름이 보이고, 질문에 맞춰 생각해요",
        description:
          "웹 「내 계정」의 연결된 자비수 목록에 「사무실 PC · 컴퓨터 이름」처럼 보여요. 「자비수 로그인 모델(베타)」과 「자비수 기본」은 질문이 쉬운지 어려운지에 맞춰 생각 깊이를 알아서 정해요.",
      },
    ],
  },
  {
    version: "1.6.0",
    items: [
      {
        title: "자비수 계정으로 로그인",
        description:
          "왼쪽 목록 아래의 「로그인」이나 「설정 › 계정」에서 로그인하세요. 계정에서 쓸 수 있는 AI 모델을 키를 넣지 않고 바로 써요. 연결할 때 이 PC가 내 PC인지 사무실 PC인지 물어요. 로그인한 뒤 내 이메일을 누르면 「로그아웃」이 나와요. 로그인하지 않아도 전처럼 쓸 수 있어요.",
      },
      {
        title: "다른 PC에서 대화를 이어 가요",
        description:
          "대화 연동을 켜면 대화의 글을 자비수 계정에 보관해, 다른 PC의 자비수에서 이어 볼 수 있어요. 이 PC에 이미 있던 대화도 같은 기준으로 올라가요. 파일 내용·명령 결과·AI의 생각 부분은 이 PC에만 남고, 사무실 PC는 받기만 해요.",
      },
      {
        title: "개인정보가 보이는 대화는 올리지 않아요",
        description:
          "주민등록번호·전화번호·계좌 번호·비밀 키 같은 것이 보이는 대화는 저절로 올리지 않아요. 올릴지 애매한 대화는 「설정 › 계정」에서 여러 개를 골라 「이대로 정하기」로 한 번에 정해요.",
      },
      {
        title: "연구 도우미 일머리",
        description:
          "「연구 도우미로 나눠서 조사해 줘」처럼 말하면 문헌 읽기·자료 정리·분석·반박 찾기를 일꾼 여럿에게 동시에 맡길 수 있어요. 숫자와 인용을 따로 다시 확인하고, 면담 녹취를 둘이 따로 분류해 어긋난 곳만 보여 줘요. 일꾼 수만큼 비용이 늘고, 면담 녹취는 무료 모델에서 쓰지 마세요.",
      },
      {
        title: "긴 대화 정리 안내와 보관 표시",
        description:
          "대화가 모델 한도의 70%쯤 차면 지금 정리할지 한 번 물어요. 정리하면 답이 빨라지고 질문마다 드는 비용이 줄어요. 대화 연동을 켠 PC에서는 왼쪽 목록의 대화마다 구름(내 클라우드)·PC(이 PC에만) 표시가 붙고, 「전체 · 내 클라우드 · 이 PC만」으로 골라 볼 수 있어요.",
      },
    ],
  },
  {
    version: "1.5.10",
    items: [
      {
        title: "대화를 내용으로 찾고, 이름을 바꿔요",
        description:
          "「대화 검색」(Ctrl+K)이 제목뿐 아니라 대화 안의 말까지 찾아요(두 글자부터). 대화의 ⋯ 메뉴에 「대화 이름 바꾸기」가 생겼고, 작업실의 ⋯ 메뉴에서 「상단 고정」을 누르면 그 작업실이 늘 맨 위에 있어요.",
      },
      {
        title: "작업실을 옮기면 대화도 함께",
        description:
          "작업실의 ⋯ 메뉴에서 「대화 담기」를 누르면 그 작업실의 대화가 폴더 안(.jabisu)에 들어가요. 폴더를 압축해 다른 PC의 자비수에서 열면 대화도 따라와요. 누를 때만 담고, 그 폴더를 남에게 보내면 대화도 함께 가요.",
      },
      {
        title: "다른 AI가 아는 나를 가져오기",
        description:
          "설정 → 환경 설정 → 가져오기에서 문장을 복사해 ChatGPT·Claude·Gemini에 보내고, 받은 답을 붙여 넣으세요. 내 PC의 파일 하나에 적어 두고 모든 대화에서 참고해요.",
      },
      {
        title: "브라우저 로그인이 이어져요",
        description:
          "앱 안의 브라우저에서 한 번 로그인하면, 같은 작업실의 다른 대화에서도 로그인돼 있어요. 로그인은 작업실마다 따로 보관해요.",
      },
      {
        title: "일머리가 처음부터 켜져 있어요",
        description:
          "기본 일머리 16개가 모두 켜진 채 시작해요. 웹 화면을 만들 때 쓰는 「화면 디자인」 일머리가 새로 들어왔고, 설정의 일머리 목록에 초록 「켜짐」 표시가 보여요. 쓰지 않는 일머리는 설정에서 끄면 돼요.",
      },
    ],
  },
  {
    version: "1.5.9",
    items: [
      {
        title: "국산 AI, K-EXAONE 2.5 연결",
        description:
          "LG AI연구원의 K-EXAONE 2.5를 쓸 수 있어요. exaone.ai에서 API 키를 무료로 발급받아 「설정 › 공급자」의 EXAONE에 붙여 넣으세요. 키는 발급일부터 30일 동안 쓸 수 있어요.",
      },
      {
        title: "그려서 설명하기",
        description:
          "「그림으로 설명해 줘」라고 하면 손그림 같은 그림을 그리고, 단계를 하나씩 넘겨 볼 수 있어요. 그림 도구(약 28MB)는 처음 쓸 때 물어본 뒤 내려받아요.",
      },
      {
        title: "화면 말을 우리말로",
        description:
          "스킬은 「일머리」, MCP는 「일손빌림」, 플러그인은 「일머리묶음」이라고 불러요. 하는 일은 그대로이고 이름만 바뀌었어요. 처음 나오는 곳에는 「일머리 (스킬)」처럼 원래 이름도 함께 보여요.",
      },
      {
        title: "법률 번호를 정확하게",
        description:
          "법령을 찾으면 「법률 제21065호」 같은 진짜 공포번호를 함께 알려 줘요. 전에는 법제처 관리 번호를 법률 번호처럼 쓰는 일이 있었어요.",
      },
      {
        title: "업데이트하면 바뀐 점을 알려 줘요",
        description:
          "지금 보시는 이 창이에요. 업데이트한 뒤 한 번만 떠요. 보고 싶지 않으면 「다시 보지 않기」를 누르거나 설정에서 끄세요.",
      },
    ],
  },
]

const MAX = 5

const parts = (version: string) => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(version.trim())

  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined
}

const compare = (a: readonly number[], b: readonly number[]) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!

/**
 * The highlights of the releases after `previous` up to `current`, newest first. A version that cannot be read gives
 * none: an unknown order is not shown as news.
 */
export function highlightsSince(previous: string, current: string, list = JABISU_HIGHLIGHTS): JabisuHighlight[] {
  const before = parts(previous)
  const now = parts(current)

  if (!before || !now) return []

  return list
    .flatMap((release) => {
      const version = parts(release.version)

      return version && compare(version, before) > 0 && compare(version, now) <= 0 ? release.items : []
    })
    .slice(0, MAX)
}

/** The pages of the running release, for reading them again: the newest release up to `current` that has any. */
export function highlightsOf(current: string, list = JABISU_HIGHLIGHTS): readonly JabisuHighlight[] {
  const now = parts(current)

  if (!now) return []

  return (
    list.find((release) => {
      const version = parts(release.version)

      return version && compare(version, now) <= 0
    })?.items ?? []
  )
}
