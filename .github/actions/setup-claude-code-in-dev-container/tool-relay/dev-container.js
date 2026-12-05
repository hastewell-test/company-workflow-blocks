"use strict";
const { spawn } = require("child_process");

const largestFileBytes = 100 * 1024 * 1024;
const longestScriptRunMs = 120 * 1000;

const lookUpFilesScript = [
  'root=$(cd "$1" && pwd -P) || exit 2',
  "with_content=$2",
  "shift 2",
  "real_path() {",
  '  realpath "$1" 2> /dev/null || readlink -f "$1" 2> /dev/null',
  "}",
  "is_root_or_below_root() {",
  '  case "$1" in',
  '    "$root" | "$root"/*) return 0 ;;',
  "  esac",
  "  return 1",
  "}",
  "for file; do",
  '  if [ -e "$file" ] && real=$(real_path "$file"); then',
  '    if ! is_root_or_below_root "$real"; then',
  "      echo outside",
  '    elif [ -d "$file" ]; then',
  "      echo folder",
  '    elif [ ! -f "$file" ]; then',
  "      echo other",
  "    else",
  '      if [ -x "$file" ]; then mode=x; else mode=-; fi',
  '      size=$(wc -c < "$file") || exit 3',
  '      echo "$mode $((size))"',
  '      if [ "$with_content" = yes ]; then cat "$file" || exit 3; fi',
  "    fi",
  "  else",
  "    parent=${file%/*}",
  '    if [ ! -e "${parent:-/}" ] || ! real=$(real_path "${parent:-/}") || ! is_root_or_below_root "$real"; then',
  "      echo outside",
  '    elif [ -d "$parent" ]; then',
  "      echo missing",
  "    else",
  "      echo below-file",
  "    fi",
  "  fi",
  "done",
  "echo end",
].join("\n");

const writeFileInHomeScript = [
  "umask 077",
  'folder="$HOME/$1"',
  'mkdir -p "$folder" && cat > "$folder/.$2.new" && mv -f "$folder/.$2.new" "$folder/$2" && printf %s "$folder/$2"',
].join("\n");

const unreadableError = "the files could not be read in the dev container";

class FileLookUpOutput {
  constructor(files, withContent, onFail) {
    this.files = files;
    this.withContent = withContent;
    this.onFail = onFail;
    this.filesLookedUp = [];
    this.line = Buffer.alloc(0);
    this.fileBeingRead = null;
    this.ended = false;
    this.error = null;
  }

  fail(text) {
    this.error = this.error ?? text;
    this.onFail();
  }

  take(chunk) {
    while (chunk.length > 0 && !this.error) {
      if (this.fileBeingRead) {
        chunk = this.takeContentPart(chunk);
        continue;
      }
      const lineEnd = chunk.indexOf(10);
      if (lineEnd < 0) {
        this.line = Buffer.concat([this.line, chunk]);
        chunk = chunk.subarray(chunk.length);
        if (this.line.length > 64) this.fail(unreadableError);
        continue;
      }
      const text = Buffer.concat([this.line, chunk.subarray(0, lineEnd)]).toString();
      this.line = Buffer.alloc(0);
      chunk = chunk.subarray(lineEnd + 1);
      this.takeLine(text);
    }
  }

  takeContentPart(chunk) {
    const part = chunk.subarray(0, this.fileBeingRead.size - this.fileBeingRead.length);
    this.fileBeingRead.chunks.push(part);
    this.fileBeingRead.length += part.length;
    if (this.fileBeingRead.length === this.fileBeingRead.size) this.takeContent();
    return chunk.subarray(part.length);
  }

  takeContent() {
    const content = Buffer.concat(this.fileBeingRead.chunks, this.fileBeingRead.size);
    this.filesLookedUp.push({ kind: "file", executable: this.fileBeingRead.executable, content });
    this.fileBeingRead = null;
  }

  takeLine(text) {
    const file = this.files[this.filesLookedUp.length];
    const fileHeader = /^([x-]) (\d{1,15})$/.exec(text);
    if (this.ended) {
      this.fail(unreadableError);
    } else if (text === "end") {
      this.ended = true;
    } else if (file === undefined) {
      this.fail(unreadableError);
    } else if (["outside", "missing", "below-file", "folder", "other"].includes(text)) {
      this.filesLookedUp.push({ kind: text });
    } else if (!fileHeader) {
      this.fail(`'${file}' could not be read in the dev container`);
    } else if (!this.withContent) {
      this.filesLookedUp.push({ kind: "file", executable: fileHeader[1] === "x" });
    } else if (Number(fileHeader[2]) > largestFileBytes) {
      this.fail(`'${file}' is larger than ${largestFileBytes} bytes`);
    } else {
      this.fileBeingRead = { executable: fileHeader[1] === "x", size: Number(fileHeader[2]), chunks: [], length: 0 };
      if (this.fileBeingRead.size === 0) this.takeContent();
    }
  }

  result(exitCode) {
    if (this.error) return { error: this.error };
    const complete = exitCode === 0 && this.ended && !this.fileBeingRead && this.line.length === 0 &&
      this.filesLookedUp.length === this.files.length;
    return complete ? { files: this.filesLookedUp } : { error: unreadableError };
  }
}

class DevContainer {
  constructor(devContainersToolPath, id) {
    this.devContainersToolPath = devContainersToolPath;
    this.id = id;
    this.processes = new Set();
  }

  run(script, args, stdio) {
    const child = spawn(
      this.devContainersToolPath,
      ["exec", "--container-id", this.id, "sh", "-c", script, "sh", ...args],
      { stdio },
    );
    this.processes.add(child);
    child.on("error", () => this.processes.delete(child));
    child.on("exit", () => this.processes.delete(child));
    return child;
  }

  lookUpFiles(allowedRootFolder, files, withContent) {
    return new Promise((resolve) => {
      const child = this.run(
        lookUpFilesScript,
        [allowedRootFolder, withContent ? "yes" : "no", ...files],
        ["ignore", "pipe", "ignore"],
      );
      const output = new FileLookUpOutput(files, withContent, () => child.kill());
      const timeoutError = `the files could not be read in the dev container within ${longestScriptRunMs / 1000} seconds`;
      const timer = setTimeout(() => output.fail(timeoutError), longestScriptRunMs);
      child.stdout.on("data", (chunk) => output.take(chunk));
      child.on("error", () => {
        clearTimeout(timer);
        resolve({ error: "the dev container could not be reached" });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve(output.result(code));
      });
    });
  }

  writeFileInHome(folder, file, content) {
    return new Promise((resolve) => {
      const child = this.run(writeFileInHomeScript, [folder, file], ["pipe", "pipe", "ignore"]);
      const timer = setTimeout(() => child.kill(), longestScriptRunMs);
      let output = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (text) => { output += text; });
      child.stdin.on("error", () => {});
      child.on("error", () => resolve(null));
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve(code === 0 && output.startsWith("/") && output.endsWith(`/${file}`) ? output : null);
      });
      child.stdin.end(content);
    });
  }

  stopRunningScripts() {
    for (const child of this.processes) child.kill();
  }
}

module.exports = { DevContainer, largestFileBytes, longestScriptRunMs };
