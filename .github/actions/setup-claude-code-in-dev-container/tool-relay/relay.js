"use strict";
const fs = require("fs");
const path = require("path");
const { listenForBridgesScript, endRefusedBridgeScript } = require("./bridge-scripts.js");
const { DevContainer, longestScriptRunMs } = require("./dev-container.js");
const { bridgeToolServers } = require("./tool-server-bridging.js");
const { permissionRulesOf, permissionsOfServer } = require("./tool-permissions.js");
const { connectToolServerToBridge } = require("./tool-server-connection.js");
const { secretVariablesIn, nameOfSecretIn } = require("../secret-detection/secret-detection.js");
const { forEachLine } = require("./tool-protocol-messages.js");
const { logWritingTo } = require("./log-entries.js");

const [devContainersToolPath, containerId, containerWorkspaceFolder] = process.argv.slice(3);
const callFolder = path.resolve(process.argv[2]);
const fetchedToolServerProgramsFolder = path.resolve(process.argv[6]);
const variableNamePatterns = {
  namesOfSecretVariables: new RegExp(process.argv[7]),
  namesOfVariablesForClaudeCode: new RegExp(process.argv[8]),
};
const callFolderName = path.basename(callFolder);
const devContainer = new DevContainer(devContainersToolPath, containerId);
const serverProcesses = new Set();
const mostStartsPerServer = 8;
const writeLogEntry = (entry) => console.log(`${new Date().toISOString()} ${entry}`);
const log = logWritingTo(writeLogEntry);

function readClaudeCodeArguments() {
  return fs.readFileSync(path.join(callFolder, "claude-code-arguments"), "utf8").split("\0").slice(0, -1);
}

async function bridgeToolServersInArguments(args, howToRunServerOutside) {
  const serversToRunOutside = {};
  const bridge = async (configTextOrPath) => {
    const bridged = await bridgeToolServers(
      configTextOrPath, callFolderName, howToRunServerOutside, { fetchedToolServerProgramsFolder, log },
    );
    Object.assign(serversToRunOutside, bridged.serversToRunOutside);
    return bridged.configText;
  };
  const rewrittenArgs = [];
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--mcp-config" && index + 1 < args.length) {
      rewrittenArgs.push(args[index], await bridge(args[++index]));
    } else if (args[index].startsWith("--mcp-config=")) {
      rewrittenArgs.push(`--mcp-config=${await bridge(args[index].slice("--mcp-config=".length))}`);
    } else {
      rewrittenArgs.push(args[index]);
    }
  }
  return { rewrittenArgs, serversToRunOutside };
}

function writeRewrittenArguments(rewrittenArgs) {
  const text = rewrittenArgs.map((arg) => `${arg}\0`).join("");
  const secret = nameOfSecretIn(text, secretVariablesIn(process.env, variableNamePatterns));
  if (secret) {
    throw new Error(
      `could not copy the arguments of Claude Code into the dev container, because they hold the value of ${secret}`,
    );
  }
  fs.writeFileSync(path.join(callFolder, "rewritten-claude-code-arguments"), text, { mode: 0o600 });
}

function endRefusedBridge(name, instance) {
  devContainer.run(endRefusedBridgeScript, [`${callFolderName}/${name}.${instance}`], ["ignore", "ignore", "ignore"]);
}

function startServerForAnnouncement(line, startCounts, serversToRunOutside, permissionRules) {
  const [name, instance] = line.split(" ");
  if (!Object.hasOwn(serversToRunOutside, name) || !/^[0-9a-f]{16}$/.test(instance ?? "")) {
    log`ignored an announcement that names no relayed server`;
    return;
  }
  startCounts[name] = (startCounts[name] ?? 0) + 1;
  if (startCounts[name] > mostStartsPerServer) {
    log`refused to start the server ${name} again (start ${startCounts[name]})`;
    endRefusedBridge(name, instance);
    return;
  }
  log`started the server ${name} (start ${startCounts[name]})`;
  connectToolServerToBridge({
    name, instance, server: serversToRunOutside[name], callFolderName, callFolder, devContainer,
    containerWorkspaceFolder, variableNamePatterns, serverProcesses, writeLogEntry,
    permissions: permissionsOfServer(permissionRules, name),
  });
}

function listenForBridges(serversToRunOutside, permissionRules) {
  return new Promise((resolve, reject) => {
    const startCounts = {};
    let listening = false;
    const rejectUnlessListening = () => {
      if (!listening) reject(new Error("could not make the folder of the bridges in the dev container"));
    };
    const announcements = devContainer.run(listenForBridgesScript, [callFolderName], ["pipe", "pipe", "ignore"]);
    const timer = setTimeout(rejectUnlessListening, longestScriptRunMs);
    announcements.stdin.on("error", () => {});
    announcements.on("error", rejectUnlessListening);
    announcements.on("exit", rejectUnlessListening);
    forEachLine(announcements.stdout, (line) => {
      if (listening) {
        startServerForAnnouncement(line, startCounts, serversToRunOutside, permissionRules);
        return;
      }
      listening = line === "ready";
      clearTimeout(timer);
      if (listening) resolve();
    });
  });
}

function stopScriptsAndServers() {
  devContainer.stopRunningScripts();
  for (const serverProcess of serverProcesses) serverProcess.kill();
}

function stop() {
  stopScriptsAndServers();
  process.exit(0);
}

async function relayToolServers(howToRunServerOutside) {
  process.on("SIGTERM", stop);
  const args = readClaudeCodeArguments();
  const { rewrittenArgs, serversToRunOutside } = await bridgeToolServersInArguments(args, howToRunServerOutside);
  writeRewrittenArguments(rewrittenArgs);
  const permissionRules = permissionRulesOf(args, process.cwd());
  if (Object.keys(serversToRunOutside).length > 0) await listenForBridges(serversToRunOutside, permissionRules);
  fs.writeFileSync(path.join(callFolder, "tool-relay-ready"), "");
}

function runToolRelay(howToRunServerOutside) {
  relayToolServers(howToRunServerOutside).catch((error) => {
    log`stopped, because of the error ${error.message}`;
    stopScriptsAndServers();
    process.exit(1);
  });
}

module.exports = { runToolRelay };
