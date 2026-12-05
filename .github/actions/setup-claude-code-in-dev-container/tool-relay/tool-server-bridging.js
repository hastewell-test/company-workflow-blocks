"use strict";
const fs = require("fs");
const { bridgeScript } = require("./bridge-scripts.js");

function parseConfig(text) {
  try {
    const config = JSON.parse(text);
    return config && typeof config === "object" ? config : null;
  } catch {
    return null;
  }
}

function readConfig(configTextOrPath, log) {
  const inlineConfig = parseConfig(configTextOrPath);
  if (inlineConfig) return inlineConfig;
  let fileText;
  try {
    fileText = fs.readFileSync(configTextOrPath, "utf8");
  } catch {
    return null;
  }
  const fileConfig = parseConfig(fileText);
  if (fileConfig) log(`read the tool servers of the file ${configTextOrPath}`);
  return fileConfig;
}

async function bridgeToolServers(configTextOrPath, callFolderName, howToRunServerOutside, context) {
  const { log } = context;
  const config = readConfig(configTextOrPath, log);
  if (!config) {
    log("kept an --mcp-config that is neither JSON nor a file with JSON as it is");
    return { configText: configTextOrPath, serversToRunOutside: {} };
  }
  const serversToRunOutside = {};
  for (const [name, server] of Object.entries(config.mcpServers ?? {})) {
    const howToRunOutside = await howToRunServerOutside(name, server, context);
    if (howToRunOutside === undefined) {
      log(`kept the server ${name} in the dev container`);
    } else {
      serversToRunOutside[name] = howToRunOutside;
      config.mcpServers[name] = { command: "sh", args: ["-c", bridgeScript, "bridge", callFolderName, name] };
    }
  }
  return { configText: JSON.stringify(config), serversToRunOutside };
}

module.exports = { bridgeToolServers };
