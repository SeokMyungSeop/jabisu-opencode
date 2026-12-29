export * as ScheduleHeld from "./held.js"

import { spawn } from "node:child_process"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "path"
import { JabisuSafety } from "../safety.js"
import { ScheduleAlone } from "./alone.js"

// A Python program can put any name together while it runs, so looking through its text beforehand is not the whole of
// it. Python tells of what a program is about to do - connect, start another program, open a file - to a hook that cannot
// be taken off again, and what a schedule's own programs may not do stops there. Python takes the hook in by itself from
// a file of this name in a folder it is told of.

const FILE = "sitecustomize.py"

/** Says so in the program's own words, for the AI to read, and for the person in what it answers. */
const SCRIPT = String.raw`# 자비수: 예약이 혼자 일할 때 파이썬 프로그램을 작업실 안에 둔다.
import os
import re
import socket
import sys


def _hold():
    def bound(key):
        key = key.upper()
        return key.startswith(("JABISU_", "PYTHONPATH", "PYTHONHOME", "PYTHONNOUSERSITE")) or key.endswith("_PROXY")

    rooms = [part for part in os.environ.get("JABISU_ALONE", "").split(os.pathsep) if part]
    if not rooms:
        return
    known = [os.path.normcase(way(room)) for room in rooms for way in (os.path.abspath, os.path.realpath)]
    home = tuple(dict.fromkeys(known))
    room = known[:2]
    kept = os.environ.get("JABISU_KEPT", "")
    # Where the files are that could be kept, when some could not be.
    was = os.environ.get("JABISU_WAS", "")
    began = float(os.environ.get("JABISU_BEGAN") or "inf")
    hosts = tuple(part for part in os.environ.get("JABISU_HOSTS", "").split(os.pathsep) if part)
    # Folders of which nothing is kept, so that what was there before cannot be told.
    not_kept = set(${JSON.stringify([...ScheduleAlone.UNKEPT])})
    steers = re.compile(r"${JabisuSafety.STEERS}", re.I)
    own = tuple(os.path.normcase(part) for part in os.environ.get("JABISU_OWN", "").split(os.pathsep) if part)
    fixed = {key: value for key, value in os.environ.items() if bound(key)}
    sep = os.sep
    stopped = "예약이 혼자 일할 때는 %s 수 없어요. 자비수가 막았어요."
    ask = " 꼭 필요하면 edit나 write 도구로 그 파일만 고치면 사람에게 허락을 물어요."
    real = os.fspath, os.path.abspath, os.path.normcase, os.fsdecode
    there, truly, info = os.path.lexists, os.path.realpath, os.stat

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
        if os.name != "nt" or not said.startswith(("\\\\", "\\??\\")):
            return False
        plain = said[4:] if said[:4] in ("\\\\?\\", "\\\\.\\", "\\??\\") else ""
        if len(plain) > 1 and plain[1] == ":" or plain.lower() in ("nul", "con"):
            return False
        host = plain[4:] if plain[:4].upper() == "UNC\\" else said[2:]
        return host.partition("\\")[0].lower() not in hosts

    def nowhere(name):
        said = text(name)
        return said is None or said.lower() in ("nul", os.devnull, "conout$", "conin$", ":memory:", "")

    def within(whole, rooms):
        return any(whole == own or whole.startswith(own.rstrip(sep) + sep) for own in rooms)

    def inside(name):
        _, abspath, normcase, _ = real
        return nowhere(name) or within(normcase(abspath(text(name))), home)

    # Whether a file was there before the run, which goes by when it came about.
    def older(whole):
        try:
            found = info(whole)
        except (FileNotFoundError, NotADirectoryError):
            return False
        except OSError:
            return True
        if found.st_mode & 0o170000 == 0o040000:
            return False
        born = getattr(found, "st_birthtime", found.st_ctime if os.name == "nt" else 0)
        return born * 1000 < began

    def stop(what, instead=""):
        raise PermissionError(stopped % what + instead)

    def reads(name):
        if elsewhere(name):
            stop("다른 컴퓨터의 폴더를 열")

    # Where a file really is, since a folder in here may be joined to one elsewhere, and its path in the 작업실.
    def placed(name):
        reads(name)
        if nowhere(name):
            return None, None
        whole = real[2](truly(text(name)))
        if not inside(name) or not within(whole, home):
            stop("작업실 밖의 파일을 고칠")
        return whole, next((whole[len(own):].lstrip(sep) for own in room if within(whole, (own,))), None)

    # The folder for temporary files is every program's, but for the one in it that the engine's own go to.
    def others(whole, what):
        if whole and older(whole) and not (what == "고칠" and within(whole, [own.rstrip(sep) + sep + "opencode" for own in home])):
            stop("전부터 있던 임시 파일을 " + what, ask)

    def writes(name):
        whole, rest = placed(name)
        if rest is None:
            return others(whole, "고칠")
        if steers.search(rest.replace(sep, "/")):
            stop("AI나 프로그램이 할 일을 정하는 설정 파일을 고칠", ask)
        loose = not_kept.intersection(rest.split(sep)) or (was and not there(os.path.join(was, rest)))
        if loose and older(whole):
            stop("고치기 전 모습을 남기지 못하는 파일을 고칠", ask)

    # What was there before the run is the person's; what the run made, and what is temporary, it may clear away.
    def gone(name):
        whole, rest = placed(name)
        if rest is None:
            return others(whole, "지우거나 옮길")
        if not kept or not rest or there(os.path.join(kept, rest)) or not_kept.intersection(rest.split(sep)):
            stop("처음부터 있던 파일을 지우거나 옮길", " 꼭 필요하면 Remove-Item이나 Move-Item 명령만 따로 실행하면 사람에게 허락을 물어요.")

    net = ("socket.__new__", "socket.connect", "socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr", "socket.getnameinfo",
           "socket.sendto", "socket.sendmsg", "socket.bind", "urllib.Request", "webbrowser.open", "http.client.connect",
           "ftplib.connect", "smtplib.connect", "poplib.connect", "imaplib.open", "nntplib.connect", "telnetlib.Telnet.open")
    run = ("subprocess.Popen", "os.system", "os.exec", "os.spawn", "os.posix_spawn", "os.fork", "os.forkpty",
           "os.startfile", "os.startfile/2", "_winapi.CreateProcess", "pty.spawn", "os.kill", "os.killpg",
           "_winapi.OpenProcess", "_winapi.TerminateProcess")
    other = ("winreg.CreateKey", "winreg.DeleteKey", "winreg.DeleteValue", "winreg.SetValue", "winreg.SaveKey",
             "winreg.LoadKey", "winreg.ConnectRegistry", "_winapi.CreateNamedPipe", "_winapi.CreateFile")
    one = ("os.mkdir", "os.truncate", "os.chmod", "os.utime", "os.chflags", "os.chown", "os.setxattr", "os.removexattr")
    less = ("os.remove", "os.rmdir", "shutil.rmtree")
    look = ("os.listdir", "os.scandir", "os.walk", "os.fwalk", "os.chdir", "glob.glob", "pathlib.Path.glob",
            "pathlib.Path.rglob", "os.listdrives", "os.listmounts", "os.listvolumes")
    libraries = ("ws2_32", "wsock32", "mswsock", "wininet", "winhttp", "urlmon", "webio", "shell32", "mpr", "netapi32")
    # Windows' own, of which packages ask only how the console and the PC are set.
    system = ("kernel32", "kernelbase", "ntdll", "user32", "advapi32", "ole32", "oleaut32", "gdi32", "msvcrt", "ucrtbase", "python dll")
    asks = ("GetConsoleMode", "SetConsoleMode", "GetStdHandle", "GetConsoleScreenBufferInfo", "GetConsoleOutputCP", "SetConsoleOutputCP",
            "GetConsoleCP", "SetConsoleCP", "GetUserDefaultUILanguage", "GetUserDefaultLocaleName", "GetACP", "GetOEMCP", "GetLastError",
            "GetSystemMetrics", "GetTickCount64", "GetVersionExW", "GetModuleHandleW", "GetCurrentProcess", "GetNativeSystemInfo",
            "IsProcessorFeaturePresent", "SetProcessDPIAware", "Py_GetVersion")
    outside = ("win32com", "pythoncom", "pywintypes", "win32api", "win32file", "win32pipe", "win32process", "win32clipboard", "comtypes",
               "clr", "pythonnet", "pycurl", "curl_cffi", "pyautogui", "pywinauto", "cffi", "_cffi_backend", "_testcapi", "_testinternalcapi")
    starting = []

    # Windows is given one line, with quotes around what has a space in it.
    def split(line):
        items, item, quoted, slashes = [], None, False, 0
        for letter in line + " ":
            if letter == "\\":
                slashes += 1
                continue
            if slashes:
                item = (item or "") + "\\" * (slashes // 2 if letter == '"' else slashes)
            if letter == '"' and slashes % 2 == 0:
                item, quoted = item or "", not quoted
            elif letter in " \t" and not quoted:
                items += [] if item is None else [item]
                item = None
            else:
                item = (item or "") + letter
            slashes = 0
        return items

    # 자비수's own scripts start one another, each with the same hold on it.
    def ours(program, args, env):
        try:
            said = split(args) if isinstance(args, str) else [text(item) for item in args]
            return (
                normal(said[0]) == normal(sys.executable)
                and program in (None, said[0], sys.executable)
                and said[1].lower().endswith(".py")
                and any(normal(said[1]).startswith(folder.rstrip(sep) + sep) for folder in own)
                and all((os.environ if env is None else env).get(key) == value for key, value in fixed.items())
            )
        except (AttributeError, IndexError, TypeError):
            return False

    def normal(name):
        _, abspath, normcase, _ = real
        return normcase(abspath(name))
    writing = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND

    def hook(event, args):
        # The start that was looked at is the very next thing Python tells of, and of that one it does not say what it is.
        looked = bool(starting)
        starting.clear()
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
        elif event == "subprocess.Popen" and ours(args[0], args[1], args[3]):
            starting.append(1)
        elif event == "_winapi.CreateProcess" and looked:
            pass
        elif event in run:
            stop("다른 프로그램을 돌릴")
        elif event == "import":
            if args[0].partition(".")[0] in outside:
                raise ImportError(stopped % ("%s를 쓸" % args[0]))
            # A program's part that came with a paper, whatever its name.
            if args[1] and inside(args[1]):
                stop("작업실에 있는 실행 파일을 파이썬에 넣을")
        elif event in ("os.putenv", "os.unsetenv"):
            if bound(text(args[0]) or ""):
                stop("이 설정을 바꿀")
        elif event in other:
            stop("윈도우 설정을 바꿀")
        elif event in one:
            writes(args[0])
        elif event in less:
            gone(args[0])
        elif event in ("os.rename", "shutil.move"):
            gone(args[0])
            writes(args[1])
        elif event == "os.link":
            writes(args[0])
            writes(args[1])
        elif event in ("os.symlink", "_winapi.CreateJunction"):
            stop("다른 곳으로 이어지는 폴더나 파일을 만들")
        elif event in ("_winapi.CopyFile2", "shutil.copyfile"):
            reads(args[0])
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
            if name:
                reads(name)
                if there(name) and inside(name):
                    stop("작업실에 있는 실행 파일을 파이썬에 넣을")
        elif event in ("ctypes.dlsym", "ctypes.dlsym/handle"):
            name = text(getattr(args[0], "_name", None)) or "python dll"
            name = os.path.basename(name).lower().removesuffix(".dll")
            if (name in system or name.startswith(("api-ms-", "python3"))) and args[1] not in asks:
                stop("윈도우 기능을 직접 부를")
        elif event == "cpython._PySys_ClearAuditHooks":
            stop("이 설정을 바꿀")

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

    # Some packages open files with a program of their own, of which Python does not tell either.
    def checked(call, test):
        def asked(*args, **named):
            for item in (*args, *named.values()):
                if isinstance(item, (str, bytes, os.PathLike)):
                    test(item)
            return call(*args, **named)

        return asked

    def fence(name, module):
        for item in dir(module):
            low = item.lower()
            if name == "pymupdf.mupdf":
                saves = any(part in low for part in ("save_", "document_writer", "documentwriter", "output_with_path"))
                opens = any(part in low for part in ("_open_", "_from_file", "_read_file", "load_journal"))
            elif name == "PIL._imagingft":
                saves, opens = False, low == "getfont"
            else:
                saves, opens = low in ("xmlfile", "htmlfile"), low in ("parse", "iterparse")
            if not saves and not opens:
                continue
            call, test = getattr(module, item), writes if saves else reads
            if isinstance(call, type) and name == "pymupdf.mupdf":
                call.__init__ = checked(call.__init__, test)
            elif callable(call):
                setattr(module, item, checked(call, test))

    class Fence:
        names = ("pymupdf.mupdf", "PIL._imagingft", "lxml.etree")

        @classmethod
        def find_spec(cls, name, path=None, target=None):
            if name not in cls.names:
                return None
            for finder in sys.meta_path:
                spec = None if finder is cls else finder.find_spec(name, path, target)
                if spec is None:
                    continue
                load = spec.loader.exec_module

                def fenced(module):
                    load(module)
                    fence(name, module)

                spec.loader.exec_module = fenced
                return spec
            return None

    sys.meta_path.insert(0, Fence)
    sys.addaudithook(hook)
    sys.jabisu_held = True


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

const name = (env: Record<string, string | undefined>, key: string) =>
  Object.keys(env).find((item) => item.toUpperCase() === key) ?? key

/**
 * What a command is started with for its Python programs to be held to these folders, the 작업실 first. `kept` is where
 * the files that were there before the run are kept, if they are, and `own` where 자비수's own scripts are. `since` says
 * when the run began, where those are that could be kept when others could not, and the other computers it may read from.
 */
export function hold(
  env: Record<string, string | undefined>,
  folder: string,
  rooms: readonly string[],
  kept: string | undefined,
  own: readonly string[] = [],
  since: { readonly began?: number; readonly was?: string; readonly hosts?: readonly string[] } = {},
) {
  const paths = name(env, "PYTHONPATH")
  env[paths] = [folder, env[paths]].filter(Boolean).join(path.delimiter)
  env.JABISU_ALONE = rooms.join(path.delimiter)
  env.JABISU_KEPT = kept ?? ""
  env.JABISU_OWN = own.join(path.delimiter)
  env.JABISU_BEGAN = String(since.began ?? "")
  env.JABISU_WAS = since.was ?? ""
  env.JABISU_HOSTS = (since.hosts ?? []).join(path.delimiter)
  // What it would write beside its own packages is not in the 작업실.
  env.PYTHONDONTWRITEBYTECODE = "1"
}

/** Sends to nowhere what a program that goes unasked would ask the internet for, as far as it goes by these. */
export function shut(env: Record<string, string | undefined>) {
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "FTP_PROXY", "ALL_PROXY"]) {
    for (const said of Object.keys(env)) if (said.toUpperCase() === key) delete env[said]
    env[process.platform === "win32" ? key : key.toLowerCase()] = "http://127.0.0.1:9"
  }
  for (const said of Object.keys(env)) if (said.toUpperCase() === "NO_PROXY") delete env[said]
}

const asked = new Map<string, Promise<boolean>>()

/**
 * Whether a Python takes the hook in. One too old for it does not, nor one that comes with a list of its own of the
 * folders it looks in. Where there is no Python nothing runs either.
 */
export function takes(python: readonly string[], env: Record<string, string | undefined>, folder: string) {
  const key = [...python, env[name(env, "PATH")]].join("\n")
  const known = asked.get(key)
  if (known) return known
  const [program, ...version] = python
  const found = new Promise<boolean>((done) => {
    const child = spawn(program, [...version, "-c", "import sys; print(getattr(sys, 'jabisu_held', None))"], {
      ...{ env: { ...process.env, ...env }, cwd: folder, windowsHide: true, timeout: 20_000 },
      stdio: ["ignore", "pipe", "ignore"],
    })
    let output = ""
    child.stdout.on("data", (chunk) => (output += chunk))
    child.on("error", (error) => done("code" in error && error.code === "ENOENT"))
    // What Windows has in its place says that there is none.
    child.on("close", (code) => done(output.trim() === "True" || code === 9009))
  })
  asked.set(key, found)
  // One that did not answer may the next time.
  void found.then((held) => held || asked.delete(key))
  return found
}
