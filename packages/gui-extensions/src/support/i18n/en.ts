export default {
  "advice.auth":
    "The API key is wrong or has expired. In Settings → Providers, disconnect this provider and connect it again with a new key.",
  "advice.auth.openrouter":
    "OpenRouter did not accept the API key. Check that the key still exists at openrouter.ai → Keys, then in Settings → Providers disconnect OpenRouter and connect it again with a new key.",
  "advice.credits":
    "The credits or usage limit have run out. Top up or raise the limit on the provider's site, and choose another model meanwhile.",
  "advice.rate":
    "Too many requests in a short time, so the provider paused them. Send again in a minute or two. Free models have daily and per-minute limits, so another model may work better.",
  "advice.network":
    "The connection dropped or the provider could not be reached. Check the internet connection and any company firewall or proxy, then send again.",
  "advice.timeout": "The answer took too long. Send again or choose a faster model.",
  "advice.server": "The provider's servers have a temporary problem. Send again shortly or choose another model.",
  "advice.content": "The provider's safety rules refused the request. Rephrase it or choose another model.",
  "advice.context":
    "The conversation and attachments are more than this model can read at once. Start a new conversation, split the files, or choose a model that reads longer text.",
  "advice.image": "This model cannot read images or PDFs. Choose a model that reads images.",
  "advice.privacy":
    "OpenRouter's privacy settings block this model. Change them at openrouter.ai → Settings → Privacy or choose another model.",
  "advice.model": "The chosen model is not available now. Choose another model from the model list.",
  "advice.opencode-free":
    "OpenCode's free models do not work in Jabisu for now. Choose an OpenRouter model under the composer, or connect OpenRouter first in Settings → Providers.",
  "advice.free-console":
    "The Jabisu free LLM console is a free trial, so it may be closed or today's share may be used up. Follow the note above, or connect your own OpenRouter key in Settings → Providers to continue now.",
  "advice.free-console.offline":
    "The Jabisu free LLM console could not be reached; it may be closed for now. Send again later, or connect your own OpenRouter key in Settings → Providers.",
  "advice.free-console.ended":
    "자비수's free model ended on January 31, 2027. Sign in to your 자비수 account or connect your own OpenRouter key in Settings → Providers, then choose another model under the message box to go on with this conversation.",
  "advice.unsupported": "This model does not support this feature. Choose another model.",
  "advice.output": "The model's answer came back broken. Send again or choose another model.",
  "advice.request": "The model refused the request. Send it again, and choose another model if it keeps failing.",
  "action.providers": "Open Providers",
  "action.report": "Report this error",
  "action.report.description":
    "Saves a screenshot of this window and opens a report form in the browser. Nothing is sent until you submit it.",
  "capture.saved": "Screenshot saved",
  "capture.attach":
    "Saved as {{name}} in Pictures › 자비수 오류 캡처 and copied to the clipboard. Attach it in the form's Screenshot question if you want to; it shows the conversation, so check it first. Uploading a file records your Google account's name and email.",
  "capture.folder": "Show in folder",
  "capture.close": "Close",
  "command.group": "Help",
  "command.report": "Report an error",
  "command.feedback": "Send feedback",
  "command.guide": "Jabisu guide",
  "tutorial.title": "Get started with Jabisu",
  "tutorial.intro": "Try these six and Jabisu is ready for your work.",
  "tutorial.done": "All done! See the guide to learn more.",
  "tutorial.guide": "Guide",
  "tutorial.hide": "Hide",
  "mission.connect.title": "Connect an AI",
  "mission.connect.description":
    "Sign in with a Jabisu account to work without a key and continue conversations on your other PCs. If you have your own key, enter it in OpenRouter.",
  "mission.connect.free":
    "To try it without signing in, agree to the notice of the Jabisu free LLM console (until January 31, 2027).",
  "mission.connect.action": "Connect",
  "mission.folders.title": "Choose your work folders",
  "mission.folders.description":
    "Add your downloads and messenger folders as received-file folders. The work assistant section is down the Preferences page.",
  "mission.folders.action": "Open settings",
  "mission.profile.title": "Make your work profile",
  "mission.profile.description":
    "Drop your duty assignment table into the new chat, fill in your position in the brackets, and send.",
  "mission.profile.action": "Try it",
  "mission.profile.prompt":
    "Make my work profile from the attached duty assignment table. My position is (grade, extension).",
  "mission.search.title": "Find a work file",
  "mission.search.description": "Ask for files you received, by what they say as well as their names.",
  "mission.search.action": "Try it",
  "mission.search.prompt": "Show me the files I received this week.",
  "mission.docs.title": "Make an office document",
  "mission.docs.description":
    "Make a memo report, minutes or press release as a Hangul file in the official layout. Fill in the brackets in the chat that opens.",
  "mission.docs.action": "Try it",
  "mission.docs.prompt":
    "Make a draft memo report as a Hangul file. Topic: (one or two lines). Leave what you do not know as (확인 필요) and ask me.",
  "mission.law.title": "Ask about a law",
  "mission.law.setup.description":
    "First get a free 법제처 key at open.law.go.kr (register this PC's public IP) and enter it in Settings → Preferences → Law lookup.",
  "mission.law.setup.action": "Enter the key",
  "mission.law.description": "See it answer from the official text, citing the article and its effective date.",
  "mission.law.action": "Try it",
  "mission.law.prompt":
    "Show me the official text of 「보조금 관리에 관한 법률」 제26조의2 and check that the articles you cite exist.",
  "guide.title": "Jabisu guide",
  "guide.intro":
    "A short guide for your first days. To try things out, use “Get started with Jabisu” on the home screen.",
  "guide.settings": "Open settings",
  "guide.web": "View on the web",
  "guide.start.title": "Getting started",
  "guide.start.body":
    "Jabisu is an AI aide you give work to by chatting. Write what you need in the composer, in your own words.\nThe first start asks how you want to begin. Signing in with a Jabisu account gives you AI models without a key and lets you continue conversations on your other PCs. Trying it without signing in uses the Jabisu free LLM console once you agree to its notice, and connecting your own key uses a key from OpenRouter or another provider. Later you change this from Sign in under the workroom list, Settings → Account, or Settings → Providers. Once signed in, clicking your email there offers Account settings and Sign out. Then pick the model under the composer.\nSigned in, turn conversation sync on in Settings → Account and the words of the conversations on your own PC are kept in the account, so your other PCs can continue them. File contents and command output stay on this PC, and a conversation that shows personal details is not sent before you are asked. An office PC shows what other PCs keep, and sends only the workrooms you move with ⋯ › Move to My cloud, after a confirmation. In the list a cloud marks a conversation in My cloud (the account) and a PC marks one on this PC only; All · My cloud · This PC shows one kind at a time.\nWhen a conversation fills about 70% of the model's limit, Jabisu asks once whether to tidy it now. Tidying turns the earlier part into a summary and makes answers faster. Turn the question off in Settings → Preferences → Long conversations.\nA chat works in a workroom (a folder); files the AI makes are saved there unless you say otherwise. 「New workroom」 at the top left makes one in Documents\\자비수 작업실, named after your first message or file.\nThe workroom list on the left holds each workroom's chats, newest first. Click one to open it as a tab at the top, or use Search chats (Ctrl+K) to find an older one, by its title or by what was said in it (two letters or more). The leftmost button at the top hides or shows the list.\nRight-click a workroom, or click its ⋯, to pin it to the top, rename it, pack or unpack its conversations, or delete it. A pinned workroom stays at the top of the list. A workroom made with 「New workroom」 renames its folder too, and deleting it offers 「Delete folder and conversations」 (the folder goes to the Recycle Bin and the workroom's chats are deleted with it) or 「Only from the list」; a folder you added yourself only changes in, or leaves, the list.\nRight-click a chat, or click its ⋯, to rename it or delete just that chat. A deleted chat cannot be brought back; the workroom's files stay.\nChats are kept inside Jabisu, not in the workroom folder. To move a workroom to another PC, first choose 「Pack conversations」 so its chats are written into the folder (.jabisu); zip the folder, and the Jabisu that opens it there reads them in (or choose 「Unpack conversations」). A folder packed this way carries the chats to whoever receives it, so delete its .jabisu folder first if you do not want that.\nA chat the AI is working in shows a pulsing verdigris light in the list, and a chat with a new reply shows a small dot.\nWhile the AI works through several steps, the progress strip above the composer shows where it is and a generous estimate of the time left, such as “About 2 min left”.\nOn a new conversation, the chips under the composer (Report, Meeting minutes, Press release, Find a law, Automate a chore) fill it with a question frame: replace the (e.g. …) parts with yours. The AI asks only about blanks it really needs.\nDrop files into the composer for the AI to read: Hangul, Word, Excel, PowerPoint and PDF. In a workroom made with 「New workroom」 they are also copied into its folder; the originals stay where they are.",
  "guide.ask": "Ask 자비수",
  "guide.ask.prompt": "I have a question about using 자비수: ",
  "guide.trouble.title": "When something does not work",
  "guide.trouble.body":
    "For anything not here, press “Ask 자비수” below and paste what the window says. When no AI is connected it cannot answer, so look here first.\n“The API key is wrong or has expired”: check under openrouter.ai → Keys that the key is still there, then disconnect it in Settings → Providers and connect a new one.\n“Out of credits or over the limit”: add credits at openrouter.ai → Credits, or raise that key's limit under Keys. In a hurry, choose a cheaper model under the message box.\n“Too many requests”: send it again in a minute or two, or choose another model.\n“The provider could not be reached”: check the internet connection. If it happens only on an office PC, ask IT whether openrouter.ai is blocked.\n“The model cannot be used now”: choose another model under the message box and go on with the same conversation.\nIf an answer seems to have stopped, look for a permission request above the message box. If there is none, stop it with the square button and send “go on”.\nIf it is slow, lower the thinking level beside the model's name or choose a faster model. Start a new conversation when one has grown long.\nIf a file is not found, choose its folder in Settings → Preferences → Work assistant, or drop the file into the message box.\nHangul distribution documents and documents with a password cannot be read. Ask the sender for an ordinary one, or save it without the password first.\nIf the letters are small, press Ctrl and + together. Ctrl and 0 is the original size.\nIf a “Failed to fetch” screen shows as it opens, close the window, end “opencode-cli.exe” in Task Manager (Ctrl+Shift+Esc) and open it again.\nIf there is no update button, press “Check now” in Settings → Preferences → Updates. Conversations, settings and the sign-in stay.",
  "guide.work.title": "Work assistant",
  "guide.work.body":
    "Choose folders in Settings → Preferences → Work assistant. The Jabisu work folder (Documents\\자비수 업무) is always searched.\nAdd your downloads and messenger folders as received-file folders, and the folders you file work in as work storage folders.\nAsk “find the notice I received last week” and Jabisu finds it by name and by what the documents say.\nAttach your duty assignment table and ask for your work profile; every chat then knows your duties.",
  "guide.schedule.title": "Schedules (work at set times)",
  "guide.schedule.body":
    "Say “every Monday at 9, list the new documents in this folder in a table” and a card shows the name, the time, the work and the model. It is kept only when you press Schedule. You can also make one under “Schedules” on the left, where a work journal, a morning briefing and a weekly report are ready.\n“Work” opens a new conversation at that time and the AI works there; each run costs money. “Remind” only shows your words, free.\nSchedules run while 자비수 is open or waits beside the clock. To let them run with the window closed, turn on Settings → Preferences → Quick call → “Wait in the background after the window closes”. If the PC was off, a missed one runs once, late.\nFiles in the workroom are made and changed without asking. They are kept as they were for 30 days: press “Put changed files back” under the schedule's earlier runs (over 200 MB, files changed by commands are not kept). It waits for your approval before it deletes or moves files, changes files outside the workroom, opens an address neither the request nor a search named, or runs a program that reaches the internet or is not known. After a day without an answer it goes on without that part, and “Finish the rest” takes it up later.\nThree failures in a row pause it with the reason. Removing a schedule leaves the conversations and files it made. The free console can only remind.",
  "guide.documents.title": "Making documents",
  "guide.documents.body":
    "Ask for “a Hangul report from this”, “an Excel table of this” or “five slides on this” and Jabisu makes the file.\nIf Python is needed the first time, the AI asks before installing it.\nFiles are saved in the workroom; open them from the file view beside the chat.",
  "guide.admin.title": "Office document forms",
  "guide.admin.body":
    'Say "make a result report from this", "make the minutes", "draft a press release", "write a trip report" or "sum it up as a memo report" and it makes a Hangul file in the official layout.\nIt has the title box, the □ ○ - outline, summary tables and the press release header, and it checks how dates, times and amounts are written and suggests plainer official words.\nIt never makes up figures, quotes or attendees; it leaves (확인 필요) and asks.\nSay "check how this report is written" to have a document you wrote checked.',
  "guide.law.title": "Law lookup",
  "guide.law.body":
    'Enter a 법제처 key in Settings → Preferences → Law lookup to turn it on. Get one free at open.law.go.kr by signing up and applying for the OPEN API, and register the public IP address this PC uses on the internet. If it lists the data to use, choose all of it; 자비수 says so when you look for data the key was not approved for.\nIt answers from the official text of laws, local ordinances, administrative rules, precedents and interpretations; decisions of the Constitutional Court, administrative and tax appeals, civil service appeals, the industrial accident and employment insurance review boards and the fair trade, anti-corruption, labor and privacy commissions; interpretations of the customs service and the labor ministry; treaties, English translations and legal terms; rules of schools, public institutions and local public corporations, citing 「name」 article N with its effective date.\nIt finds annexes and forms, reads them, and gives links to their Hangul and PDF files.\nFor each law it shows what the latest amendment changed, the law, decree and rule side by side, the decrees and administrative rules made under it, its amendment history, and its articles as in force on a past date. It also checks whether the laws a local ordinance carries out changed after the ordinance took effect.\nGive the articles of an amendment as they will read, and it takes the current text, makes the comparison table (신·구조문대비표) with the changes underlined, and saves it as a Hangul file.\nWhen the 소속 in your work profile (내 업무.md) names a local government, local ordinances are searched there first (such as 세종특별자치시, 경기도 수원시 or 충청북도교육청). Ask for another place or for every local government in your own words. "What laws are my duties based on?" lists each main duty\'s laws, articles and local ordinances in a table.\nIt checks the articles a report or answer cites against the official text and reports any article, paragraph or item that does not exist, and checks that cases cited by number are on record and were not changed by a later en banc judgment.\nThe words it searches for are sent to law.go.kr. Its answers are material to review; the decision stays with you.',
  "guide.skills.title": "Skills",
  "guide.skills.body":
    "Skills are know-how for particular tasks. Every bundled skill starts on, marked On in the list in Settings. Turn off the ones you do not use; the AI offers to turn one back on when you need it.\nSee, search and switch skills in Session details → Context → Skills, under the skills that are on in the Context tab, or in Settings → Preferences → Bundled skills.\nType @ in the composer to call any skill, even one that is off.",
  "guide.safety.title": "Safety and permission",
  "guide.safety.body":
    "Before the AI changes a file outside the workroom, or deletes or moves files, you are asked, every time, so only Allow once and Deny are offered. Other questions also offer Always allow, which stops the same question in this workroom.\nThis is read from the text of a command, so a program file the AI wrote can still delete files by itself; keep a copy of files that matter.\nWith Settings → Preferences → Auto-accept permissions on, the AI goes ahead with other work without asking, but deleting or moving files and changing files outside the workroom still ask. While it is on, “Auto-approve on” shows next to the model name in the composer; click it to be asked whether to turn it off.\nIf you refuse, the AI stops instead of finding another way, and tells you how to do it yourself.\nWhat you ask and the files the AI reads go to the company of the model you chose; check sensitive material first.",
  "guide.more.title": "More",
  "guide.more.body":
    "Press Ctrl+Alt+J in any program to bring Jabisu to the front, and again to hide it. Settings → Preferences → Quick call changes or turns off the keys, and keeps Jabisu waiting after its window closes or gets it ready when Windows starts.\nAttach a recording or video to have it transcribed with times and speakers; turn it on in Settings → Preferences → Transcription. Missing parts and doubtful lines are marked (확인 필요); if it stopped partway, read the same file again to transcribe only the missing parts.\nCosts show in won (not on the free console). The donut in Session details and in the Context tab shows how much of the context each part uses; the Context tab also lists the skills this chat used and how the MCP servers are doing.\nAsked for facts, the AI answers with the key answer, then details, then sources, and gives only source links it has opened and checked. What it could not check is marked 「확인 불가」, what has no source 「출처 미확인」, and guesses 「~로 추정됨」.\nAsk for a drawing, such as “explain how a leave request gets approved with a drawing”, or press the “Explain by drawing” chip in a new chat: the AI draws it by hand and you step through it. The first time it asks before downloading the drawing tools (about 28 MB). Drawings are kept in the 작업실's 「그림」 folder. For an exact picture to put in a report or slides, say something like “make the complaint-handling steps a picture for my report”: Jabisu draws it as SVG, so Hangul comes out as written, and saves a PNG beside it for Hangul and PowerPoint. Click a file name in an answer to open that file beside the chat.\nYou can bring over what another AI (ChatGPT, Claude, Gemini) knows about you: in Settings → Preferences → Bring, copy the sentence, send it to that AI, paste its answer and press Bring. It is written to Documents\\자비수 업무\\가져온 기억.md and every chat reads it; edit or delete the file to change what Jabisu knows.\nSign in once in the in-app browser and the other chats of the same workroom are signed in too. Sign-ins are kept per workroom.\nFor fun, the 「명경 사주풀이」 skill comes installed. Ask for a reading, such as a birth date, time and place, and it is calculated on the 명경 server. To stop using it, turn the myungkyung skill off in Settings, which turns the 명경 server off too. To keep an MCP server on, turn it on in Settings → Extensions → MCP (Ctrl+; turns it on in this workroom only). The birth details go to the 명경 server for the calculation and are not stored.\nWhen something fails, follow the advice under the error, or send a report.",
}
