import { describe, expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { utils, write as writeWorkbook } from "xlsx"
import { openWorkDatabase } from "#jabisu-work-database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { WorkCard } from "@opencode/core/plugin/jabisu/work/card-tool"
import { WorkIndexer } from "@opencode/core/plugin/jabisu/work/indexer"
import { WorkDuties } from "@opencode/core/plugin/jabisu/work/duties"
import { WorkIndex } from "@opencode/core/plugin/jabisu/work/index"
import { WorkProfile } from "@opencode/core/plugin/jabisu/work/profile"
import { WorkSearch } from "@opencode/core/plugin/jabisu/work/search-tool"
import { WorkSettings } from "@opencode/core/plugin/jabisu/work/settings"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { testEffect } from "../lib/effect"
import { tmpdirScoped } from "../fixture/tmpdir"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([FSUtil.node])))

const write = (file: string, content: string, modified?: Date) =>
  Effect.promise(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, content)
    if (modified) await fs.utimes(file, modified, modified)
  })

// A saved-work folder and an index of it in a separate data folder.
const setup = Effect.gen(function* () {
  const folder = (yield* tmpdirScoped()).path
  const data = (yield* tmpdirScoped()).path
  const config = (yield* tmpdirScoped()).path
  const file = WorkIndex.file({ data, config })

  yield* Effect.promise(() => fs.mkdir(path.dirname(file), { recursive: true }))
  const db = openWorkDatabase(file)!
  WorkIndex.migrate(db)
  WorkIndex.track(db, [{ folder, role: "saved" }])
  yield* Effect.addFinalizer(() => Effect.sync(() => db.close()))

  return { folder, global: { data, config }, db }
})

const indexAll = (db: NonNullable<ReturnType<typeof openWorkDatabase>>) =>
  Effect.gen(function* () {
    while (yield* WorkIndex.extractNext(db));
  })

const names = (hits: readonly { path: string }[]) => hits.map((hit) => path.basename(hit.path)).toSorted()

describe("WorkIndex", () => {
  it.live("finds files by name and by document text, in Korean, with words of any length", () =>
    Effect.gen(function* () {
      const { folder, db } = yield* setup

      yield* write(
        path.join(folder, "디지털헬스케어", "중간보고(안).txt"),
        "AI기반 디지털헬스케어서비스 실증사업 중간 점검 결과",
      )
      yield* write(path.join(folder, "과학벨트 기본계획.md"), "과학벨트 기능지구 육성 계획과 가속기 산업 클러스터")
      yield* write(path.join(folder, "사진.png"), "not a document")
      yield* write(path.join(folder, "~$잠금 파일.docx"), "office lock file")

      expect((yield* WorkIndex.scan(db, folder)).files).toBe(3)
      yield* indexAll(db)

      const search = (words: string[], where: WorkIndex.Query["where"] = "all") =>
        WorkIndex.search(db, { words, where, limit: 10 })

      expect(names(search(["헬스케어"], "name"))).toEqual(["중간보고(안).txt"])
      expect(names(search(["가속기", "클러스터"], "content"))).toEqual(["과학벨트 기본계획.md"])
      expect(search(["가속기"], "content")[0]?.snippet).toContain("«가속기»")
      // Two-letter words are below the trigram length and still match.
      expect(names(search(["점검"], "content"))).toEqual(["중간보고(안).txt"])
      expect(search(["없는말"])).toEqual([])
      // The chosen folder's own path never matches a name search.
      expect(search([path.basename(folder)], "name")).toEqual([])
    }),
  )

  it.live("finds what text files from older Korean programs say, also in an index made before it could", () =>
    Effect.gen(function* () {
      const { folder, db } = yield* setup
      const search = () => names(WorkIndex.search(db, { words: ["예산초과"], where: "content", limit: 10 }))

      // 「예산초과」 in code page 949, as Excel saves a CSV, and as Notepad's 유니코드.
      yield* Effect.promise(async () => {
        await fs.writeFile(
          path.join(folder, "집행 현황.csv"),
          new Uint8Array([0xbf, 0xb9, 0xbb, 0xea, 0xc3, 0xca, 0xb0, 0xfa]),
        )
        await fs.writeFile(path.join(folder, "메모.txt"), Buffer.from("\ufeff예산초과", "utf16le"))
      })
      yield* write(path.join(folder, "보고.md"), "예산초과")
      yield* WorkIndex.scan(db, folder)
      yield* indexAll(db)
      expect(search()).toEqual(["메모.txt", "보고.md", "집행 현황.csv"])

      // An index of version 2 holds broken text for the one and none for the other; opening it reads those two again with
      // what could not be read, and no text that was read well, which a file that is open elsewhere just then would lose.
      yield* write(path.join(folder, "그림.hwpx"), "PK\u0003\u0004 cut short")
      yield* WorkIndex.scan(db, folder)
      yield* indexAll(db)
      db.run("update texts set body = '����' where rowid in (select id from files where ext = 'csv')")
      db.run("delete from texts where rowid in (select id from files where name = '메모.txt')")
      db.run("update files set text_state = 'unsupported' where name = '메모.txt'")
      db.run("update meta set value = '2' where key = 'version'")
      expect(search()).toEqual(["보고.md"])
      WorkIndex.migrate(db)
      const waiting = () =>
        db.all<{ name: string }>("select name from files where text_state = 'pending'").map((row) => row.name)
      expect(waiting().toSorted()).toEqual(["그림.hwpx", "메모.txt", "집행 현황.csv"])
      expect(search()).toEqual(["보고.md"])
      yield* indexAll(db)
      expect(search()).toEqual(["메모.txt", "보고.md", "집행 현황.csv"])
      // Once is enough.
      WorkIndex.migrate(db)
      expect(waiting()).toEqual([])
      // One of version 3 has only what could not be read then, as more can be now.
      db.run("update meta set value = '3' where key = 'version'")
      WorkIndex.migrate(db)
      expect(waiting()).toEqual(["그림.hwpx"])
    }),
  )

  it.live("reads again a PDF of which an older index left out the letters of a font that is not in it", () =>
    Effect.gen(function* () {
      const { folder, db } = yield* setup
      const search = (word: string) => names(WorkIndex.search(db, { words: [word], where: "content", limit: 10 }))
      const text = "BT /F1 12 Tf 20 100 Td (Budget 2026) Tj /F2 12 Tf 0 -20 Td <BB34C9C0AC1CB2E4B9AC> Tj ET"
      const pdf = [
        "%PDF-1.4",
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 8 0 R /F2 5 0 R >> >> >> endobj",
        `4 0 obj << /Length ${text.length} >> stream`,
        text,
        "endstream endobj",
        "5 0 obj << /Type /Font /Subtype /Type0 /BaseFont /Dotum /Encoding /UniKS-UTF16-H /DescendantFonts [6 0 R] >> endobj",
        "6 0 obj << /Type /Font /Subtype /CIDFontType2 /BaseFont /Dotum /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 1 >> /FontDescriptor 7 0 R >> endobj",
        "7 0 obj << /Type /FontDescriptor /FontName /Dotum /Flags 6 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 850 /Descent -150 /CapHeight 700 /StemV 80 >> endobj",
        "8 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
        "trailer << /Root 1 0 R >>",
        "%%EOF",
      ].join("\n")
      yield* write(path.join(folder, "계획.pdf"), pdf)
      yield* write(path.join(folder, "잡힌 것.pdf"), pdf)
      yield* WorkIndex.scan(db, folder)
      yield* indexAll(db)
      expect(search("무지개다리")).toEqual(["계획.pdf", "잡힌 것.pdf"])

      // What version 3 had of them. Until they are read again, and when one cannot be just then, they are found by it.
      db.run("update texts set body = 'Budget 2026'")
      db.run("update meta set value = '3' where key = 'version'")
      WorkIndex.migrate(db)
      expect([search("무지개다리"), search("Budget")]).toEqual([[], ["계획.pdf", "잡힌 것.pdf"]])
      yield* Effect.promise(() => fs.rm(path.join(folder, "잡힌 것.pdf")))
      yield* indexAll(db)
      expect([search("무지개다리"), search("Budget")]).toEqual([["계획.pdf"], ["계획.pdf", "잡힌 것.pdf"]])
      expect(WorkIndex.stats(db)).toMatchObject([{ ready: 2, pending: 0 }])
    }),
  )

  it.live("reads again a workbook of which an older index had the days of the week as (aaa)", () =>
    Effect.gen(function* () {
      const { folder, db } = yield* setup
      const search = (word: string) => names(WorkIndex.search(db, { words: [word], where: "content", limit: 10 }))
      const sheet = utils.aoa_to_sheet([["교육 날짜"], [46204]])
      sheet.A2.z = "yyyy-mm-dd(aaa)"
      const book = { SheetNames: ["교육"], Sheets: { 교육: sheet } }
      yield* Effect.promise(async () => {
        await fs.writeFile(path.join(folder, "교육.xlsx"), writeWorkbook(book, { type: "buffer", bookType: "xlsx" }))
        await fs.writeFile(path.join(folder, "교육.xls"), writeWorkbook(book, { type: "buffer", bookType: "biff8" }))
      })
      yield* write(path.join(folder, "메모.txt"), "2026-07-01(aaa)")
      yield* WorkIndex.scan(db, folder)
      yield* indexAll(db)
      expect(search("07-01(수)")).toEqual(["교육.xls", "교육.xlsx"])

      db.run("update texts set body = '교육 날짜 2026-07-01(aaa)'")
      db.run("update meta set value = '3' where key = 'version'")
      WorkIndex.migrate(db)
      expect(search("07-01(aaa)")).toHaveLength(3)
      yield* indexAll(db)
      expect([search("07-01(수)"), search("07-01(aaa)")]).toEqual([["교육.xls", "교육.xlsx"], ["메모.txt"]])
    }),
  )

  it.live("reads a file that could not be opened again when told to, and not before", () =>
    Effect.gen(function* () {
      const { folder, db } = yield* setup
      const [fresh, older] = [path.join(folder, "새 보고.txt"), path.join(folder, "옛 보고.txt")]
      const saved = new Date(2026, 6, 1)
      const place = write(fresh, "새로 적은 내용", saved).pipe(Effect.andThen(write(older, "다시 읽은 내용", saved)))
      const search = (word: string) => names(WorkIndex.search(db, { words: [word], where: "content", limit: 10 }))
      yield* place
      yield* WorkIndex.scan(db, folder)
      // The one has the text of an older index. Neither can be opened now, and nothing tells when that is over.
      db.run("insert into texts (rowid, body) select id, '전에 읽은 내용' from files where path = ?", older)
      yield* Effect.promise(() => Promise.all([fs.rm(fresh), fs.rm(older)]))
      yield* indexAll(db)
      yield* place
      expect((yield* WorkIndex.scan(db, folder)).changed).toBe(0)
      expect(yield* WorkIndex.extractNext(db)).toBe(false)
      expect([search("새로 적은"), search("전에 읽은")]).toEqual([[], ["옛 보고.txt"]])
      expect(WorkIndex.stats(db)).toMatchObject([{ ready: 1, pending: 0 }])

      WorkIndex.again(db)
      yield* indexAll(db)
      expect([search("새로 적은"), search("다시 읽은"), search("전에 읽은")]).toEqual([
        ["새 보고.txt"],
        ["옛 보고.txt"],
        [],
      ])
      // Those that were read are not read once more.
      WorkIndex.again(db)
      expect(yield* WorkIndex.extractNext(db)).toBe(false)
    }),
  )

  it.effect("tries a file that could not be opened as the engine starts, and then every few minutes", () =>
    Effect.gen(function* () {
      const { folder, global, db } = yield* setup
      yield* write(path.join(folder, "잡힌 보고.txt"), "읽힌 내용")
      yield* WorkIndex.scan(db, folder)
      const hold = Effect.sync(() =>
        db.run("update files set text_state = 'unreadable', text_reason = 'it cannot be read'"),
      )
      const state = () => db.get<{ text_state: string }>("select text_state from files")?.text_state
      /** Lets the clock go on by steps the indexer keeps up with, for so long or until the file is read. */
      const pass = (minutes: number) =>
        Effect.gen(function* () {
          for (let step = 0; step < minutes * 6 && state() !== "ready"; step++) {
            yield* TestClock.adjust("10 seconds")
            yield* Effect.promise(() => Bun.sleep(5))
          }
          return state()
        })
      yield* hold
      const deps = { fs: yield* FSUtil.Service, global: Global.make({ ...global, home: (yield* tmpdirScoped()).path }) }
      yield* WorkSettings.write(deps, { received: [], saved: [folder] })
      yield* Effect.forkScoped(WorkIndexer.run(deps), { startImmediately: true })
      expect(yield* pass(2)).toBe("ready")

      yield* hold
      expect(yield* pass(2)).toBe("unreadable")
      expect(yield* pass(10)).toBe("ready")
    }),
  )

  it.live("lists the newest files, filtered by type and date, without words", () =>
    Effect.gen(function* () {
      const { folder, db } = yield* setup

      yield* write(path.join(folder, "old.txt"), "old", new Date(2026, 0, 5))
      yield* write(path.join(folder, "new.hwpx"), "x", new Date(2026, 9, 20))
      yield* write(path.join(folder, "newer.txt"), "y", new Date(2026, 9, 25))
      yield* WorkIndex.scan(db, folder)

      const recent = WorkIndex.search(db, { words: [], where: "all", limit: 10 })
      expect(recent.map((hit) => path.basename(hit.path))).toEqual(["newer.txt", "new.hwpx", "old.txt"])
      expect(recent.every((hit) => hit.match === "recent")).toBe(true)

      const october = WorkIndex.search(db, {
        words: [],
        where: "all",
        since: new Date(2026, 9, 1).getTime(),
        extensions: ["txt"],
        limit: 10,
      })
      expect(names(october)).toEqual(["newer.txt"])
    }),
  )

  it.live("follows changes: new, edited, renamed and deleted files and folders", () =>
    Effect.gen(function* () {
      const { folder, db } = yield* setup
      const report = path.join(folder, "보고서.txt")

      yield* write(report, "첫 번째 내용")
      yield* WorkIndex.scan(db, folder)
      yield* indexAll(db)

      yield* write(report, "고친 내용입니다")
      yield* WorkIndex.change(db, folder, report)
      expect(db.get<{ text_state: string }>("select text_state from files where path = ?", report)?.text_state).toBe(
        "pending",
      )
      yield* indexAll(db)
      expect(names(WorkIndex.search(db, { words: ["고친"], where: "content", limit: 5 }))).toEqual(["보고서.txt"])
      expect(WorkIndex.search(db, { words: ["첫"], where: "content", limit: 5 })).toEqual([])

      const moved = path.join(folder, "보관", "보고서-최종.txt")
      yield* Effect.promise(() => fs.mkdir(path.dirname(moved), { recursive: true }))
      yield* Effect.promise(() => fs.rename(report, moved))
      yield* WorkIndex.change(db, folder, report)
      yield* WorkIndex.change(db, folder, path.dirname(moved))
      expect(names(WorkIndex.search(db, { words: [], where: "all", limit: 5 }))).toEqual(["보고서-최종.txt"])

      yield* Effect.promise(() => fs.rm(path.dirname(moved), { recursive: true }))
      yield* WorkIndex.change(db, folder, path.dirname(moved))
      expect(WorkIndex.search(db, { words: [], where: "all", limit: 5 })).toEqual([])
    }),
  )

  it.live("reports each folder's role and coverage, searches by role, and drops a folder the user removed", () =>
    Effect.gen(function* () {
      const { folder, db } = yield* setup
      const received = (yield* tmpdirScoped()).path

      yield* write(path.join(folder, "a.txt"), "가나다")
      yield* write(path.join(folder, "b.txt"), "라마바")
      yield* write(path.join(folder, "c.zip"), "zip")
      yield* write(path.join(received, "받은 공문.txt"), "협조 요청")
      WorkIndex.track(db, [
        { folder: received, role: "received" },
        { folder, role: "saved" },
      ])
      yield* WorkIndex.scan(db, folder)
      yield* WorkIndex.extractNext(db)

      expect(WorkIndex.stats(db)).toEqual([
        { folder: received, role: "received", files: 0, documents: 0, ready: 0, pending: 0, earlier: 0 },
        { folder, role: "saved", files: 3, documents: 2, ready: 1, pending: 1, earlier: 0 },
      ])

      yield* WorkIndex.scan(db, received)
      expect(names(WorkIndex.search(db, { words: [], where: "all", role: "received", limit: 5 }))).toEqual([
        "받은 공문.txt",
      ])
      expect(WorkIndex.search(db, { words: ["공문"], where: "name", role: "saved", limit: 5 })).toEqual([])

      WorkIndex.track(db, [{ folder: received, role: "received" }])
      expect(WorkIndex.stats(db).map((row) => row.folder)).toEqual([received])
      expect(names(WorkIndex.search(db, { words: [], where: "all", limit: 5 }))).toEqual(["받은 공문.txt"])
    }),
  )

  it.live("tells the model how to find files, and what is not indexed yet", () =>
    Effect.gen(function* () {
      const { folder, global, db } = yield* setup

      yield* write(path.join(folder, "공문.txt"), "디지털헬스케어 실증사업 협조 요청")
      yield* WorkIndex.scan(db, folder)

      const tool = WorkSearch.tool(global)
      const before = yield* tool.execute({ query: "실증사업", where: "content" })
      expect(before.output.hits).toEqual([])
      expect(before.content).toContain("1 documents' text not indexed yet, found by name only")

      yield* indexAll(db)
      const after = yield* tool.execute({ query: "실증사업" })
      expect(after.output.hits.map((hit) => path.basename(hit.path))).toEqual(["공문.txt"])
      expect(after.content).toContain(path.join(folder, "공문.txt"))
      expect(after.content).toContain("saved work")
      // The line of what it says is not one more file.
      expect(after.output.hits[0]).toHaveProperty("snippet")
      expect(after.content).toStartWith("1 files ")

      // One read again, as after an update, is found by the text it had, which is not by its name only.
      db.run("update files set text_state = 'pending'")
      yield* write(path.join(folder, "새 공문.txt"), "새 협조 요청")
      yield* WorkIndex.scan(db, folder)
      const again = yield* tool.execute({ query: "실증사업", where: "content" })
      expect(again.output.hits.map((hit) => path.basename(hit.path))).toEqual(["공문.txt"])
      expect(again.content).toContain(
        "2 documents (1 documents' text not indexed yet, found by name only; 1 documents being read again, until then found by the text they had)",
      )

      const empty = yield* WorkSearch.tool({ data: (yield* tmpdirScoped()).path, config: global.config }).execute({
        query: "실증사업",
      })
      expect(empty.content).toContain("Settings → Preferences (환경 설정) → 업무 비서")
    }),
  )
})

describe("WorkSettings", () => {
  it.live("keeps each chosen folder once in one role, always indexes its own folder, and offers received folders", () =>
    Effect.gen(function* () {
      const config = (yield* tmpdirScoped()).path
      const home = (yield* tmpdirScoped()).path
      const deps = { fs: yield* FSUtil.Service, global: Global.make({ config, home }) }
      const jabisu = WorkProfile.folder({ home })
      const downloads = path.join(home, "Downloads")
      const work = path.join(home, "업무")

      expect(yield* WorkSettings.read(deps)).toEqual({ received: [], saved: [] })
      expect(yield* WorkSettings.roots(deps)).toEqual([])

      const saved = yield* WorkSettings.write(deps, {
        received: [downloads, `${downloads}\\`],
        saved: [work, downloads, jabisu],
      })
      expect(saved).toEqual({ received: [downloads], saved: [work] })
      expect(yield* WorkSettings.read(deps)).toEqual(saved)

      for (const name of [
        "Documents/자비수 업무",
        "Downloads",
        "Documents/세종 메신저 받은 파일",
        "Documents/카카오톡 받은 파일",
        "Documents/기타",
      ])
        yield* Effect.promise(() => fs.mkdir(path.join(home, name), { recursive: true }))

      expect(yield* WorkSettings.roots(deps)).toEqual([
        { folder: jabisu, role: "jabisu" },
        { folder: downloads, role: "received" },
        { folder: work, role: "saved" },
      ])
      const offered = (env: NodeJS.ProcessEnv) =>
        WorkSettings.candidates(deps, env).pipe(
          Effect.map((items) =>
            items.map((item) => [path.relative(home, item.path).replaceAll("\\", "/"), item.kind] as const),
          ),
        )
      expect(yield* offered({})).toEqual([
        ["Downloads", "downloads"],
        ["Documents/세종 메신저 받은 파일", "messenger"],
        ["Documents/카카오톡 받은 파일", "messenger"],
      ])

      // OneDrive has moved Documents into its own folder, where a messenger saves from then on.
      const cloud = path.join(home, "OneDrive")
      yield* Effect.promise(() => fs.mkdir(path.join(cloud, "문서", "카카오톡 받은 파일"), { recursive: true }))
      expect(yield* offered({ OneDrive: cloud, OneDriveConsumer: cloud })).toEqual([
        ["Downloads", "downloads"],
        ["Documents/세종 메신저 받은 파일", "messenger"],
        ["Documents/카카오톡 받은 파일", "messenger"],
        ["OneDrive/문서/카카오톡 받은 파일", "messenger"],
      ])

      // A server that does not answer would hold the settings back for twenty seconds.
      const looked: string[] = []
      const watched = {
        ...deps.fs,
        readDirectoryEntries: (folder: string) =>
          Effect.sync(() => void looked.push(folder)).pipe(Effect.andThen(Effect.succeed([]))),
      }
      yield* WorkSettings.candidates({ ...deps, fs: watched }, { OneDrive: "\\\\192.0.2.1\\share\\OneDrive" })
      expect(looked).toEqual([path.join(home, "Documents")])
    }),
  )
})

const PROFILE = `# 내 업무

- 소속: 어느 시 어느 과

## 주업무
- 디지털헬스케어 실증사업 지원 (2026-03-01~)
  - 스마트병원 구축
- 과학벨트 기능지구 업무 (2026-09-01~)

## 대행
- 내가 대신하는 업무: 행정7급 — 물품 구매
- 나를 대신하는 사람: 행정7급

## 관련 업무 (확인한 회색지대)
- (아직 없음)

## 지난 업무
- 전통시장 상품권 (2025-01-01~2026-02-28)
`

describe("업무 카드", () => {
  test("reads the duties a person has now from the profile", () => {
    expect(WorkDuties.parse(PROFILE)).toEqual([
      { kind: "main", name: "디지털헬스케어 실증사업 지원", parts: ["스마트병원 구축"] },
      { kind: "main", name: "과학벨트 기능지구 업무", parts: [] },
      { kind: "cover", name: "행정7급 — 물품 구매", parts: [] },
    ])
    expect(WorkDuties.core("2026년 디지털헬스케어 실증사업 지원 계획(안)")).toEqual(["디지털헬스케어", "실증사업"])
  })

  test("reads duties numbered or indented by a tab, as people write them", () => {
    const main = (name: string, parts: string[] = []) => ({ kind: "main" as const, name, parts })
    expect(WorkDuties.parse("## 주업무\n\n1. 예산 관리\n가. 본예산\n나. 추경\n2. 주민자치회 운영\n")).toEqual([
      main("예산 관리", ["본예산", "추경"]),
      main("주민자치회 운영"),
    ])
    expect(WorkDuties.parse("## 주업무\n- 주민자치회 운영\n\t- 위원 위촉\n")).toEqual([
      main("주민자치회 운영", ["위원 위촉"]),
    ])
    expect(WorkDuties.parse("## 주업무\n가. 예산 관리\n나. 홍보 업무\n")).toEqual([
      main("예산 관리"),
      main("홍보 업무"),
    ])
  })

  test("reads a list indented as a whole, and the marks of a 공문", () => {
    const main = (name: string, parts: string[] = []) => ({ kind: "main" as const, name, parts })
    expect(WorkDuties.parse("## 주업무\n  - 예산 관리\n    - 추경\n  - 홍보 업무\n")).toEqual([
      main("예산 관리", ["추경"]),
      main("홍보 업무"),
    ])
    expect(WorkDuties.parse("## 주업무\n□ 예산 관리\n ㅇ 본예산\n  - 편성\n□홍보 업무\n")).toEqual([
      main("예산 관리", ["본예산", "편성"]),
      main("홍보 업무"),
    ])
    expect(WorkDuties.parse("## 주업무\n① 예산 관리\n② 홍보 업무\n")).toEqual([main("예산 관리"), main("홍보 업무")])
    expect(WorkDuties.parse("## 주업무\n(1) 예산 관리\n(가) 본예산\n(2) 홍보 업무\n")).toEqual([
      main("예산 관리", ["본예산"]),
      main("홍보 업무"),
    ])
    // 「1. → 가. → 1)」 without indents, and projects numbered under a dash.
    expect(WorkDuties.parse("## 주업무\n1. 예산 관리\n가. 본예산\n1) 편성\n2. 홍보 업무\n")).toEqual([
      main("예산 관리", ["본예산", "편성"]),
      main("홍보 업무"),
    ])
    expect(WorkDuties.parse("## 주업무\n- 예산 관리\n1. 편성\n2. 추경\n- 홍보 업무\n")).toEqual([
      main("예산 관리", ["편성", "추경"]),
      main("홍보 업무"),
    ])
    // Another section starts its own list, and what is left out takes its projects along.
    expect(
      WorkDuties.parse(
        "## 주업무\n1. 예산 관리\n## 대행\n- 나를 대신: 이주무관\n  - 인계 메모\n## 관련 업무\n- 홍보\n",
      ),
    ).toEqual([main("예산 관리"), { kind: "related", name: "홍보", parts: [] }])
  })

  it.live("finds files for a duty with only common words in its name, and says when there are more", () =>
    Effect.gen(function* () {
      const { folder, db } = yield* setup

      for (let index = 0; index < 61; index++) yield* write(path.join(folder, `홍보 자료 ${index}.txt`), "내용")
      yield* write(path.join(folder, "예산 편성.txt"), "내용")
      yield* WorkIndex.scan(db, folder)
      const duty = (name: string) => ({ kind: "main" as const, name, parts: [] })
      expect(WorkDuties.trace(db, duty("예산 관리"))).toMatchObject({ files: { length: 1 }, more: false })
      expect(WorkDuties.trace(db, duty("홍보 업무"))).toMatchObject({ files: { length: 60 }, more: true })
    }),
  )

  it.live("finds each duty's files, what comes back, and subjects no duty names", () =>
    Effect.gen(function* () {
      const { folder, global, db } = yield* setup
      const home = (yield* tmpdirScoped()).path
      const now = Date.now()
      const ago = (days: number) => new Date(now - days * 24 * 60 * 60 * 1000)

      yield* write(path.join(folder, "디지털헬스케어 실증사업 협약서.txt"), "협약", ago(3))
      yield* write(path.join(folder, "스마트병원 구축 11월 정산내역.txt"), "정산", ago(40))
      yield* write(path.join(folder, "스마트병원 구축 12월 정산내역.txt"), "정산", ago(5))
      yield* write(path.join(folder, "메모.txt"), "과학벨트 기능지구 입주 기업 면담", ago(2))
      for (const [index, name] of ["감염병 대응 회의자료", "감염병 물품 현황", "감염병 비상연락 체계"].entries())
        yield* write(path.join(folder, `${name}.txt`), "내용", ago(index + 1))
      yield* write(path.join(folder, "감염병 예전 자료.txt"), "내용", ago(200))
      yield* WorkIndex.scan(db, folder)
      yield* indexAll(db)

      const fsUtil = yield* FSUtil.Service
      const tool = WorkCard.tool({ fs: fsUtil, global: { ...global, home } })
      expect((yield* tool.execute({})).output.state).toBe("no-profile")

      yield* write(WorkProfile.file({ home }), PROFILE)
      // 자비수's own folder is indexed too; its notes name every duty and count for none.
      yield* write(path.join(WorkProfile.cards({ home }), "과학벨트.md"), "과학벨트 기능지구 업무 카드")
      WorkIndex.track(db, [
        { folder: WorkProfile.folder({ home }), role: "jabisu" },
        { folder, role: "saved" },
      ])
      yield* WorkIndex.scan(db, WorkProfile.folder({ home }))
      yield* indexAll(db)
      const all = yield* tool.execute({})
      expect(all.output.duties.map((duty) => [duty.name, duty.files])).toEqual([
        ["디지털헬스케어 실증사업 지원", 3],
        ["과학벨트 기능지구 업무", 1],
        ["행정7급 — 물품 구매", 1],
      ])
      // Named by three documents of the last three months, and by no duty.
      expect(all.output.unclaimed).toMatchObject([{ word: "감염병", files: 3 }])
      expect(all.output.repeats).toMatchObject([{ name: "스마트병원 구축 정산내역", months: { length: 2 } }])
      expect(all.content).toContain("let the user confirm")

      const one = yield* tool.execute({ duty: "과학 벨트" })
      expect(one.output.duties.map((duty) => duty.recent.map((file) => path.basename(file.path)))).toEqual([
        ["메모.txt"],
      ])
      expect(one.output.unclaimed).toEqual([])
      expect((yield* tool.execute({ duty: "없는 업무" })).output).toMatchObject({
        state: "no-duty",
        duties: { length: 3 },
      })
    }),
  )
})
