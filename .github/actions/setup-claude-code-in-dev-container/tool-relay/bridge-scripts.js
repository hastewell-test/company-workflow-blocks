"use strict";

const folderOfAllBridges = "$HOME/.claude-code-wrapper/tool-servers";

const listenForBridgesScript = [
  "umask 077",
  `folder="${folderOfAllBridges}/$1"`,
  'rm -rf "$folder"',
  'mkdir -p "$folder" && mkfifo "$folder/announcements" && exec 3<> "$folder/announcements" 4<&0 || exit 1',
  "(cat <&4 > /dev/null; echo stop >&3) &",
  "echo ready",
  'while IFS= read -r line <&3 && [ "$line" != stop ]; do',
  '  echo "$line"',
  "done",
  'for pipe in "$folder"/*/to-server "$folder"/*/from-server; do',
  '  if [ -p "$pipe" ]; then true 5<> "$pipe"; fi',
  "done",
  'rm -rf "$folder"',
].join("\n");

const bridgeScript = [
  `folder="${folderOfAllBridges}/$1"`,
  'instance=$(od -An -N8 -tx1 /dev/urandom | tr -d " \\n")',
  'pipes="$folder/$2.$instance"',
  'mkdir "$pipes" && mkfifo "$pipes/to-server" "$pipes/from-server" || exit 1',
  'echo "$2 $instance" > "$folder/announcements" || exit 1',
  "exec 3<&0",
  'dd bs=65536 <&3 > "$pipes/to-server" 2> /dev/null &',
  "to_server=$!",
  'dd bs=65536 < "$pipes/from-server" 2> /dev/null',
  'kill "$to_server" 2> /dev/null',
  "exit 0",
].join("\n");

const readMessagesForServerScript = `exec dd bs=65536 < "${folderOfAllBridges}/$1/to-server"`;

const writeAnswersForClaudeCodeScript = `exec dd bs=65536 > "${folderOfAllBridges}/$1/from-server"`;

const endRefusedBridgeScript = [
  `pipes="${folderOfAllBridges}/$1"`,
  'true 5<> "$pipes/from-server"',
  'true 5<> "$pipes/to-server"',
].join("\n");

module.exports = {
  listenForBridgesScript,
  bridgeScript,
  readMessagesForServerScript,
  writeAnswersForClaudeCodeScript,
  endRefusedBridgeScript,
};
