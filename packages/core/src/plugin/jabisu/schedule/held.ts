export * as ScheduleHeld from "./held.js"

import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "path"

// A Python program can put any name together while it runs, so looking through its text beforehand is not the whole of
// it. Python tells of what a program is about to do - connect, start another program, open a file - to a hook that cannot
// be taken off again, and what a schedule's own programs may not do stops there. Python takes the hook in by itself from
// a file of this name in a folder it is told of.

const FILE = "sitecustomize.py"

/** Says so in the program's own words, for the AI to read, and for the person in what it answers. */
const SCRIPT = String.raw`# 자비수: 예약이 혼자 일할 때 파이썬 프로그램을 작업실 안에 둔다.
import os
import socket
import sys


def _hold():
    rooms = [part for part in os.environ.get("JABISU_ALONE", "").split(os.pathsep) if part]
    if not rooms:
        return
    known = [os.path.normcase(way(room)) for room in rooms for way in (os.path.abspath, os.path.realpath)]
    home = tuple(dict.fromkeys(known))
    room = known[:2]
    kept = os.environ.get("JABISU_KEPT", "")
    sep = os.sep
    stopped = "예약이 혼자 일할 때는 %s 수 없어요. 자비수가 막았어요."
    real = os.fspath, os.path.abspath, os.path.normcase, os.fsdecode
    there = os.path.lexists

    def text(name):
        fspath, _, _, fsdecode = real
        try:
            return fsdecode(fspath(name))
        except TypeError:
            return None

    def elsewhere(name):
        said = text(name)
        if said is None:
            return False
        said = said.replace("/", "\\") if os.name == "nt" else said
        if os.name != "nt" or not said.startswith("\\\\"):
            return False
        plain = said[4:] if said[:4] in ("\\\\?\\", "\\\\.\\") else ""
        return not (len(plain) > 1 and plain[1] == ":") and plain.lower() not in ("nul", "con")

    def inside(name):
        said = text(name)
        if said is None or said.lower() in ("nul", os.devnull, "conout$", "conin$", ":memory:", ""):
            return True
        _, abspath, normcase, _ = real
        whole = normcase(abspath(said))
        return any(whole == room or whole.startswith(room.rstrip(sep) + sep) for room in home)

    def stop(what, instead=""):
        raise PermissionError(stopped % what + instead)

    def reads(name):
        if elsewhere(name):
            stop("다른 컴퓨터의 폴더를 열")

    def writes(name):
        reads(name)
        if not inside(name):
            stop("작업실 밖의 파일을 고칠")

    # What was there before the run is the person's; what the run made, and what is temporary, it may clear away.
    def gone(name):
        writes(name)
        _, abspath, normcase, _ = real
        whole = normcase(abspath(text(name) or ""))
        for own in room:
            if whole == own or whole.startswith(own.rstrip(sep) + sep):
                if not kept or whole == own or there(os.path.join(kept, whole[len(own):].lstrip(sep))):
                    stop("처음부터 있던 파일을 지우거나 옮길", " 꼭 필요하면 Remove-Item이나 Move-Item 명령만 따로 실행하면 사람에게 허락을 물어요.")
                return

    net = ("socket.__new__", "socket.connect", "socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr", "socket.getnameinfo",
           "socket.sendto", "socket.sendmsg", "socket.bind", "urllib.Request", "webbrowser.open", "http.client.connect",
           "ftplib.connect", "smtplib.connect", "poplib.connect", "imaplib.open", "nntplib.connect", "telnetlib.Telnet.open")
    run = ("subprocess.Popen", "os.system", "os.exec", "os.spawn", "os.posix_spawn", "os.fork", "os.forkpty",
           "os.startfile", "os.startfile/2", "_winapi.CreateProcess", "pty.spawn")
    other = ("winreg.CreateKey", "winreg.DeleteKey", "winreg.DeleteValue", "winreg.SetValue", "winreg.SaveKey",
             "winreg.LoadKey", "winreg.ConnectRegistry", "_winapi.CreateNamedPipe", "_winapi.CreateFile")
    one = ("os.mkdir", "os.truncate", "os.chmod", "os.utime", "os.chflags")
    less = ("os.remove", "os.rmdir", "shutil.rmtree")
    look = ("os.listdir", "os.scandir", "os.walk", "os.fwalk", "os.chdir", "glob.glob", "pathlib.Path.glob",
            "pathlib.Path.rglob", "os.listdrives", "os.listmounts", "os.listvolumes")
    libraries = ("ws2_32", "wsock32", "mswsock", "wininet", "winhttp", "urlmon", "webio", "shell32", "mpr", "netapi32")
    writing = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND

    def hook(event, args):
        if event == "open":
            name, mode, flags = args
            if isinstance(name, int):
                return
            changes = any(letter in mode for letter in "wax+") if isinstance(mode, str) else bool((flags or 0) & writing)
            (writes if changes else reads)(name)
        elif event in net:
            # A pair of sockets of the program's own, with which some packages wake themselves.
            if event in ("socket.__new__", "socket.bind", "socket.connect") and paired():
                return
            stop("인터넷에 접속할")
        elif event in run:
            stop("다른 프로그램을 돌릴")
        elif event in other:
            stop("윈도우 설정을 바꿀")
        elif event in one:
            writes(args[0])
        elif event in less:
            gone(args[0])
        elif event in ("os.rename", "shutil.move"):
            gone(args[0])
            writes(args[1])
        elif event in ("os.link", "os.symlink"):
            writes(args[0])
            writes(args[1])
        elif event in look:
            if args and args[0] is not None and not isinstance(args[0], int):
                reads(args[0])
        elif event == "sqlite3.connect":
            name = text(args[0])
            if name is None or name.startswith("file:"):
                stop("이런 자료를 열")
            writes(name)
        elif event == "ctypes.dlopen":
            name = text(args[0]) if args and args[0] is not None else ""
            if any(library in (name or "").lower() for library in libraries):
                stop("인터넷에 접속할")

    pairs = tuple(
        getattr(call, "__code__", None)
        for call in (socket.socketpair, getattr(socket, "_fallback_socketpair", None))
    )

    def paired():
        frame = sys._getframe(2)
        for _ in range(4):
            if frame is None:
                return False
            if frame.f_code in pairs:
                return True
            frame = frame.f_back
        return False

    # Python does not tell of these, and asking whether a folder of another computer is there reaches it.
    def held(call):
        def asked(name, *more, **named):
            reads(name)
            return call(name, *more, **named)

        return asked

    for name in ("stat", "lstat", "access", "readlink"):
        if hasattr(os, name):
            setattr(os, name, held(getattr(os, name)))
    for name in ("exists", "lexists", "isfile", "isdir", "islink", "getsize", "getmtime", "getctime", "realpath",
                 "isjunction", "ismount", "samefile"):
        if hasattr(os.path, name):
            setattr(os.path, name, held(getattr(os.path, name)))

    sys.addaudithook(hook)


_hold()
del _hold
`

/** The folder Python is told of, with the file in it. */
export async function prepare(data: string) {
  const folder = path.join(data, "jabisu", "schedule", "held")
  const file = path.join(folder, FILE)
  if ((await readFile(file, "utf8").catch(() => undefined)) !== SCRIPT) {
    await mkdir(folder, { recursive: true })
    await writeFile(file, SCRIPT)
  }
  return folder
}

/**
 * What a command is started with for its Python programs to be held to these folders, the 작업실 first. `kept` is where
 * the files that were there before the run are kept, if they are.
 */
export function hold(
  env: Record<string, string | undefined>,
  folder: string,
  rooms: readonly string[],
  kept: string | undefined,
) {
  const name = Object.keys(env).find((key) => key.toUpperCase() === "PYTHONPATH") ?? "PYTHONPATH"
  env[name] = [folder, env[name]].filter(Boolean).join(path.delimiter)
  env.JABISU_ALONE = rooms.join(path.delimiter)
  env.JABISU_KEPT = kept ?? ""
  // What it would write beside its own packages is not in the 작업실.
  env.PYTHONDONTWRITEBYTECODE = "1"
}
