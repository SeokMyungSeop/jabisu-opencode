import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { InvalidRequestError } from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

// 자비수: settings and 집현전 folders the app shows for features the engine owns.

export const JabisuTranscription = Schema.Struct({
  enabled: Schema.Boolean,
  model: Schema.String,
  defaultModel: Schema.String,
  // An OpenRouter key is available, so transcription can be turned on.
  openrouter: Schema.Boolean,
}).annotate({ identifier: "JabisuTranscription" })
export type JabisuTranscription = typeof JabisuTranscription.Type

export const Jiphyeonjeon = Schema.Struct({
  name: Schema.String,
  directory: Schema.String,
  // The user's own instructions, under the fixed rules in the folder's AGENTS.md.
  instructions: Schema.String,
  // Files under its sources folder, relative to it with `/`.
  sources: Schema.Array(Schema.String),
}).annotate({ identifier: "Jiphyeonjeon" })
export type Jiphyeonjeon = typeof Jiphyeonjeon.Type

export const JiphyeonjeonList = Schema.Struct({
  root: Schema.String,
  items: Schema.Array(Jiphyeonjeon),
}).annotate({ identifier: "JiphyeonjeonList" })

// `default`: no copy of the user's; `custom`: the user's copy of the current version, which replaces the bundled
// skill; `changed`: the user's copy of an older version of a bundled skill that has changed since.
export const JabisuSkill = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  status: Schema.Literals(["default", "custom", "changed"]),
  // Whether the model is offered the skill; one that is off stays installed and is suggested when a request needs it.
  on: Schema.Boolean,
  // The Korean name, summary and search words 자비수 gives it.
  title: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
  keywords: Schema.optional(Schema.Array(Schema.String)),
  // The user's copy, when there is one.
  directory: Schema.optional(Schema.String),
}).annotate({ identifier: "JabisuSkill" })
export type JabisuSkill = typeof JabisuSkill.Type

export const JabisuSkillList = Schema.Struct({
  // The user's skills folder, where copies go and updates never write.
  folder: Schema.String,
  // Where copies the user stopped using are moved.
  backups: Schema.String,
  skills: Schema.Array(JabisuSkill),
}).annotate({ identifier: "JabisuSkillList" })
export type JabisuSkillList = typeof JabisuSkillList.Type

// The MCP servers the user turned on or off in 설정, by name; a server it does not name keeps its own setting.
export const JabisuMcpChoices = Schema.Struct({ on: Schema.Record(Schema.String, Schema.Boolean) }).annotate({
  identifier: "JabisuMcpChoices",
})
export type JabisuMcpChoices = typeof JabisuMcpChoices.Type

const SkillName = Schema.Struct({ name: Schema.String })

// A folder the work index follows, with how much of it the index holds: its files, the documents among them, and how
// many documents' text is indexed or still waiting.
export const JabisuWorkFolder = Schema.Struct({
  path: Schema.String,
  files: Schema.Number,
  documents: Schema.Number,
  ready: Schema.Number,
  pending: Schema.Number,
}).annotate({ identifier: "JabisuWorkFolder" })
export type JabisuWorkFolder = typeof JabisuWorkFolder.Type

// The folders the user chooses, by what they hold.
const JabisuWorkChoice = Schema.Struct({
  // Where received files land, such as the downloads folder and messenger folders.
  received: Schema.Array(Schema.String),
  // Where the user files their work.
  saved: Schema.Array(Schema.String),
})

export const JabisuWork = Schema.Struct({
  // 자비수's own work folder, always indexed; it holds the work profile.
  jabisu: JabisuWorkFolder,
  received: Schema.Array(JabisuWorkFolder),
  saved: Schema.Array(JabisuWorkFolder),
  // Received-file folders on this PC the app offers to add: the downloads folder and messenger folders.
  candidates: Schema.Array(Schema.Struct({ path: Schema.String, kind: Schema.Literals(["downloads", "messenger"]) })),
  // The user's work profile file, which every session reads as instructions.
  profile: Schema.Struct({ path: Schema.String, exists: Schema.Boolean }),
}).annotate({ identifier: "JabisuWork" })
export type JabisuWork = typeof JabisuWork.Type

// What the user brought over from another AI assistant, kept as a file every session reads as instructions.
export const JabisuBrought = Schema.Struct({
  path: Schema.String,
  exists: Schema.Boolean,
  // How much is in the file, for the user to see that a paste landed.
  chars: Schema.Number,
}).annotate({ identifier: "JabisuBrought" })
export type JabisuBrought = typeof JabisuBrought.Type

// The key for 법제처's law database that the law tools use; the key itself stays on the server.
export const JabisuLaw = Schema.Struct({
  configured: Schema.Boolean,
  // The saved key with most of it hidden, for the user to recognise it.
  masked: Schema.optional(Schema.String),
  // Where the user applies for a key.
  apply: Schema.String,
}).annotate({ identifier: "JabisuLaw" })
export type JabisuLaw = typeof JabisuLaw.Type

// The folder 「새 작업실」 opens a conversation in, before its first message makes the 작업실 itself.
export const JabisuWorkroomRoot = Schema.Struct({ root: Schema.String }).annotate({ identifier: "JabisuWorkroomRoot" })
export type JabisuWorkroomRoot = typeof JabisuWorkroomRoot.Type

// A 작업실 made for a conversation's first message.
export const JabisuWorkroom = Schema.Struct({ directory: Schema.String, name: Schema.String }).annotate({
  identifier: "JabisuWorkroom",
})
export type JabisuWorkroom = typeof JabisuWorkroom.Type

// When a schedule runs, on this PC's clock: once, on days of the week, on dates of the month (0 is the last day) or
// every so many minutes. The engine's `ScheduleWhen` checks it.
const JabisuScheduleDay = Schema.Literals(["월", "화", "수", "목", "금", "토", "일"])
export const JabisuScheduleWhen = Schema.Union([
  Schema.Struct({ type: Schema.Literal("once"), at: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("days"),
    days: Schema.Array(JabisuScheduleDay),
    times: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("month"),
    dates: Schema.Array(Schema.Number),
    times: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("every"),
    minutes: Schema.Number,
    from: Schema.optional(Schema.String),
    to: Schema.optional(Schema.String),
    days: Schema.optional(Schema.Array(JabisuScheduleDay)),
  }),
]).annotate({ identifier: "JabisuScheduleWhen" })
export type JabisuScheduleWhen = typeof JabisuScheduleWhen.Type

const JabisuScheduleKind = Schema.Literals(["work", "remind"])

export const JabisuScheduleRun = Schema.Struct({
  id: Schema.Number,
  // Milliseconds: when it was due, began and ended.
  due: Schema.Number,
  started: Schema.Number,
  ended: Schema.optional(Schema.Number),
  // `queued` until others have made room; `waiting` for the person's approval; `partly` done without what was not
  // approved; `continued` by the person in its conversation; `reminded` was only shown.
  outcome: Schema.Literals([
    ...["queued", "running", "waiting", "done", "partly", "failed", "stopped", "continued", "reminded"],
  ] as const),
  session: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String),
  // US dollars.
  cost: Schema.Number,
  // The files it changed whose earlier versions are kept, by their path in the 작업실.
  changed: Schema.Array(Schema.String),
  // Whether all of them are back as they were.
  back: Schema.Boolean,
}).annotate({ identifier: "JabisuScheduleRun" })
export type JabisuScheduleRun = typeof JabisuScheduleRun.Type

export const JabisuSchedule = Schema.Struct({
  id: Schema.String,
  // `work`: the AI does it in a new conversation; `remind`: only its text is shown.
  kind: JabisuScheduleKind,
  name: Schema.String,
  text: Schema.String,
  directory: Schema.String,
  // What the AI it works with is called.
  model: Schema.optional(Schema.String),
  // The connected services it uses without asking.
  unasked: Schema.optional(Schema.Array(Schema.String)),
  when: JabisuScheduleWhen,
  // The time in words, such as 평일마다 오전 9시.
  says: Schema.String,
  perDay: Schema.Number,
  status: Schema.Literals(["active", "paused", "done"]),
  reason: Schema.optional(Schema.String),
  due: Schema.optional(Schema.Number),
  // US dollars this month.
  spent: Schema.Number,
  // The latest ones, newest first.
  runs: Schema.Array(JabisuScheduleRun),
}).annotate({ identifier: "JabisuSchedule" })
export type JabisuSchedule = typeof JabisuSchedule.Type

// An AI to choose for a schedule.
export const JabisuScheduleModel = Schema.Struct({
  providerID: Schema.String,
  id: Schema.String,
  // As the app names it, with its provider where another that can be used goes by the same.
  name: Schema.String,
  // Only the one a schedule has may be listed though it cannot be used now.
  usable: Schema.Boolean,
}).annotate({ identifier: "JabisuScheduleModel" })
export type JabisuScheduleModel = typeof JabisuScheduleModel.Type

export const JabisuScheduleList = Schema.Struct({
  schedules: Schema.Array(JabisuSchedule),
  // US dollars all of them cost this month.
  spent: Schema.Number,
  // What the AI is called that a new one works with unless another is chosen; none when there is none that may.
  model: Schema.optional(Schema.String),
}).annotate({ identifier: "JabisuScheduleList" })
export type JabisuScheduleList = typeof JabisuScheduleList.Type

// Something the person should hear of: a reminder, a run that ended, or one that waits for approval.
export const JabisuScheduleNews = Schema.Struct({
  schedule: Schema.String,
  name: Schema.String,
  kind: JabisuScheduleKind,
  text: Schema.String,
  outcome: JabisuScheduleRun.fields.outcome,
  session: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String),
}).annotate({ identifier: "JabisuScheduleNews" })
export type JabisuScheduleNews = typeof JabisuScheduleNews.Type

export const JabisuGroup = HttpApiGroup.make("server.jabisu")
  .add(
    HttpApiEndpoint.get("jabisu.transcription.get", "/api/jabisu/transcription", {
      query: LocationQuery,
      success: JabisuTranscription,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.transcription.get",
          summary: "Get audio transcription settings",
          description:
            "Return whether recordings read as transcripts, the model used, and whether OpenRouter is connected.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.put("jabisu.transcription.update", "/api/jabisu/transcription", {
      query: LocationQuery,
      payload: Schema.Struct({ enabled: Schema.Boolean, model: Schema.optional(Schema.String) }),
      success: JabisuTranscription,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.transcription.update",
          summary: "Update audio transcription settings",
          description:
            "Turn transcription on or off and choose its model. Turning it on needs an OpenRouter connection.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("jabisu.jiphyeonjeon.list", "/api/jabisu/jiphyeonjeon", {
      query: LocationQuery,
      success: JiphyeonjeonList,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.jiphyeonjeon.list",
          summary: "List 집현전",
          description: "Return the folder that holds every 집현전 and each one's instructions and sources.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("jabisu.skills.list", "/api/jabisu/skills", {
      query: LocationQuery,
      success: JabisuSkillList,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.skills.list",
          summary: "List bundled skills",
          description: "Return each bundled skill and whether the user's own copy replaces it.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.skills.copy", "/api/jabisu/skills/copy", {
      query: LocationQuery,
      payload: SkillName,
      success: JabisuSkillList,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.skills.copy",
          summary: "Copy a bundled skill",
          description: "Copy a bundled skill into the user's skills folder, where it replaces the bundled one.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.skills.keep", "/api/jabisu/skills/keep", {
      query: LocationQuery,
      payload: SkillName,
      success: JabisuSkillList,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.skills.keep",
          summary: "Keep a copied skill",
          description: "Keep the user's copy after its bundled skill changed, so the change is not offered again.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.skills.reset", "/api/jabisu/skills/reset", {
      query: LocationQuery,
      payload: SkillName,
      success: Schema.Struct({ backup: Schema.String, list: JabisuSkillList }),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.skills.reset",
          summary: "Use a bundled skill again",
          description: "Move the user's copy of a bundled skill into the backup folder, so the bundled one is used.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.skills.turn", "/api/jabisu/skills/turn", {
      query: LocationQuery,
      payload: Schema.Struct({ name: Schema.String, on: Schema.Boolean }),
      success: JabisuSkillList,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.skills.turn",
          summary: "Turn a bundled skill on or off",
          description: "Choose whether the model is offered a bundled skill in every chat from now.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("jabisu.mcp.list", "/api/jabisu/mcp", {
      query: LocationQuery,
      success: JabisuMcpChoices,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.mcp.list",
          summary: "List the MCP servers turned on or off",
          description:
            "Return the MCP servers the user turned on or off for every 작업실; others keep their own setting.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.mcp.turn", "/api/jabisu/mcp/turn", {
      query: LocationQuery,
      payload: Schema.Struct({ name: Schema.String, on: Schema.Boolean }),
      success: JabisuMcpChoices,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.mcp.turn",
          summary: "Turn an MCP server on or off",
          description: "Turn an MCP server on or off in every 작업실 from now, and keep the choice after a restart.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("jabisu.work.get", "/api/jabisu/work", {
      query: LocationQuery,
      success: JabisuWork,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.work.get",
          summary: "Get the work assistant's folders",
          description:
            "Return 자비수's work folder and the chosen received-file and saved-work folders with their index coverage, folders to suggest, and the work profile.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.put("jabisu.work.update", "/api/jabisu/work", {
      query: LocationQuery,
      payload: JabisuWorkChoice,
      success: JabisuWork,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.work.update",
          summary: "Choose the work folders",
          description:
            "Replace the received-file and saved-work folders the work index follows; each must be an existing folder.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("jabisu.law.get", "/api/jabisu/law", {
      query: LocationQuery,
      success: JabisuLaw,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.law.get",
          summary: "Get the law database key",
          description: "Return whether a key for 법제처's law database is saved, and where to apply for one.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.put("jabisu.law.update", "/api/jabisu/law", {
      query: LocationQuery,
      payload: Schema.Struct({ key: Schema.String }),
      success: JabisuLaw,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.law.update",
          summary: "Save the law database key",
          description:
            "Check the key with one search of 법제처's law database and save it; an empty key removes the saved one.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("jabisu.brought.get", "/api/jabisu/brought", {
      query: LocationQuery,
      success: JabisuBrought,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.brought.get",
          summary: "Get the memory brought from another AI",
          description: "Return where the file of memory brought from another AI assistant is and how much it holds.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.brought.add", "/api/jabisu/brought", {
      query: LocationQuery,
      payload: Schema.Struct({ text: Schema.String }),
      success: JabisuBrought,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.brought.add",
          summary: "Bring memory from another AI",
          description:
            "Add the pasted export of another AI assistant's memory to the file every session reads as instructions; what was brought before stays.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("jabisu.workroom.root", "/api/jabisu/workroom", {
      query: LocationQuery,
      success: JabisuWorkroomRoot,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.workroom.root",
          summary: "Get the 작업실 folder",
          description: "Make, if needed, and return the folder that holds every 작업실 made with 「새 작업실」.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.workroom.create", "/api/jabisu/workroom", {
      query: LocationQuery,
      payload: Schema.Struct({ text: Schema.String, files: Schema.Array(Schema.String) }),
      success: JabisuWorkroom,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.workroom.create",
          summary: "Make a 작업실",
          description:
            "Make a 작업실 folder named after a conversation's first message: its first attached file, else its request.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.workroom.pack", "/api/jabisu/workroom/pack", {
      query: LocationQuery,
      payload: Schema.Struct({ directory: Schema.String }),
      success: Schema.Struct({ packed: Schema.Number, folder: Schema.String }),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.workroom.pack",
          summary: "Pack a 작업실's conversations into its folder",
          description:
            "Write the conversations held in a 작업실 into its folder, one file each, so they travel with the folder to another PC.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.workroom.unpack", "/api/jabisu/workroom/unpack", {
      query: LocationQuery,
      payload: Schema.Struct({ directory: Schema.String }),
      success: Schema.Struct({ brought: Schema.Array(Schema.String), kept: Schema.Number, failed: Schema.Number }),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.workroom.unpack",
          summary: "Read the conversations packed in a 작업실 folder",
          description:
            "Read the conversations packed in a folder in as its conversations; one that is already here is left as it is.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.workroom.rename", "/api/jabisu/workroom/rename", {
      query: LocationQuery,
      payload: Schema.Struct({ directory: Schema.String, name: Schema.String }),
      success: JabisuWorkroom,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.workroom.rename",
          summary: "Rename a 작업실",
          description:
            "Rename a 작업실 made with 「새 작업실」, its folder too, and move its conversations to the renamed folder. Fails while one of them is working or a file in the folder is open in another program.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.workroom.release", "/api/jabisu/workroom/release", {
      query: LocationQuery,
      payload: Schema.Struct({ directory: Schema.String }),
      success: HttpApiSchema.NoContent,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.workroom.release",
          summary: "Ready a 작업실 to be thrown away",
          description:
            "Stop what the server runs in a 작업실 made with 「새 작업실」, so the app can move its folder to the recycle bin. Fails while one of its conversations is working.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.workroom.keep", "/api/jabisu/workroom/keep", {
      query: LocationQuery,
      payload: Schema.Struct({
        directory: Schema.String,
        files: Schema.Array(Schema.Struct({ uri: Schema.String, name: Schema.optional(Schema.String) })),
      }),
      success: Schema.Struct({ kept: Schema.Array(Schema.String) }),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.workroom.keep",
          summary: "Keep attachments in a 작업실",
          description:
            "Copy a message's attachments (file:// paths on this computer or data: URLs) into its 작업실 made with 「새 작업실」, leaving the originals where they were. Files already there are not copied again; other folders take no copies. Returns the names kept.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("jabisu.schedule.list", "/api/jabisu/schedule", {
      query: LocationQuery,
      success: JabisuScheduleList,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.schedule.list",
          summary: "List schedules",
          description: "Return what is to be done at set times, with what came of the latest runs and their cost.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.schedule.save", "/api/jabisu/schedule", {
      query: LocationQuery,
      payload: Schema.Struct({
        // The schedule to change; a new one without it.
        id: Schema.optional(Schema.String),
        kind: JabisuScheduleKind,
        name: Schema.String,
        text: Schema.String,
        when: JabisuScheduleWhen,
        directory: Schema.String,
        // The AI it works with.
        model: Schema.optional(Schema.Struct({ providerID: Schema.String, id: Schema.String })),
      }),
      success: JabisuScheduleList,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.schedule.save",
          summary: "Keep a schedule",
          description:
            "Make a schedule or change one. Without a model, a new one works with the one last used in a conversation and a changed one keeps its own. One that cannot be used now is refused.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("jabisu.schedule.models", "/api/jabisu/schedule/models", {
      // The schedule to choose for; a new one without it.
      query: Schema.Struct({ ...LocationQuery.fields, id: Schema.optional(Schema.String) }),
      success: Schema.Array(JabisuScheduleModel),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.schedule.models",
          summary: "List the models a schedule may work with",
          description:
            "Return the models of the latest conversations and the one a first conversation starts with. The first is the one the schedule works with unless another is chosen.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.schedule.act", "/api/jabisu/schedule/act", {
      query: LocationQuery,
      payload: Schema.Struct({
        id: Schema.String,
        action: Schema.Literals(["pause", "resume", "now", "stop", "remove"]),
      }),
      success: JabisuScheduleList,
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.schedule.act",
          summary: "Pause, resume, run or remove a schedule",
          description:
            "Pause or resume a schedule, do it once now, stop the run at work, or remove it. Removing one leaves the conversations and files it made.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.schedule.restore", "/api/jabisu/schedule/restore", {
      query: LocationQuery,
      payload: Schema.Struct({ run: Schema.Number }),
      // The files put back, those that could not be since another program holds them open, and whether it brought back
      // what the run made rather than what was there before it.
      success: Schema.Struct({
        files: Schema.Array(Schema.String),
        left: Schema.Array(Schema.String),
        again: Schema.Boolean,
      }),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.schedule.restore",
          summary: "Put back the files a run changed",
          description:
            "Put the files a run changed back as they were before it. Once all are, doing it again brings back what the run made of them.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.schedule.continue", "/api/jabisu/schedule/continue", {
      query: LocationQuery,
      payload: Schema.Struct({ run: Schema.Number }),
      success: Schema.Struct({ session: Schema.String }),
      error: InvalidRequestError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.schedule.continue",
          summary: "Finish what a run left undone",
          description:
            "Ask a run's conversation to go on with what was not approved or was cut off, now that the person is there.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("jabisu.schedule.news", "/api/jabisu/schedule/news", {
      query: LocationQuery,
      success: Schema.Array(JabisuScheduleNews),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "jabisu.schedule.news",
          summary: "Take what the person should hear of",
          description:
            "Return reminders, ended runs and runs that wait for approval that were not taken before, each once.",
        }),
      ),
  )
  .annotateMerge(OpenApi.annotations({ title: "jabisu", description: "자비수 routes." }))
