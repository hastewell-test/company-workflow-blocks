"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const allSettingSources = ["user", "project", "local"];

function splitRules(text) {
  const rules = [];
  let rule = "";
  let inParentheses = false;
  for (const character of text) {
    if (character === "(") inParentheses = true;
    if (character === ")") inParentheses = false;
    if (!inParentheses && (character === "," || character === " ")) {
      if (rule) rules.push(rule);
      rule = "";
    } else {
      rule += character;
    }
  }
  if (rule) rules.push(rule);
  return rules;
}

function valuesOfOption(args, names, { variadic }) {
  const values = [];
  for (let index = 0; index < args.length; index++) {
    const name = names.find((option) => args[index] === option || args[index].startsWith(`${option}=`));
    if (!name) continue;
    if (args[index] !== name) {
      values.push(args[index].slice(name.length + 1));
      continue;
    }
    const nextIsValue = () => index + 1 < args.length && !args[index + 1].startsWith("-");
    if (variadic) {
      while (nextIsValue()) values.push(args[++index]);
    } else if (nextIsValue()) {
      values.push(args[++index]);
    }
  }
  return values;
}

function rulesOfSettings(textOrPath, folder) {
  const isText = textOrPath.trimStart().startsWith("{");
  let permissions;
  try {
    permissions = JSON.parse(isText ? textOrPath : fs.readFileSync(path.resolve(folder, textOrPath), "utf8"))
      ?.permissions;
  } catch {
    return { allow: [], deny: [] };
  }
  const rulesOf = (list) => (Array.isArray(list) ? list : []).filter(
    (rule) => typeof rule === "string" && !(rule.startsWith("mcp__") && rule.includes("(")),
  );
  return { allow: rulesOf(permissions?.allow), deny: [...rulesOf(permissions?.deny), ...rulesOf(permissions?.ask)] };
}

function permissionRulesOf(args, folder) {
  const allow = valuesOfOption(args, ["--allowedTools", "--allowed-tools"], { variadic: true }).flatMap(splitRules);
  const deny = valuesOfOption(args, ["--disallowedTools", "--disallowed-tools"], { variadic: true })
    .flatMap(splitRules);
  const addRulesOfSettings = (textOrPath) => {
    const rules = rulesOfSettings(textOrPath, folder);
    allow.push(...rules.allow);
    deny.push(...rules.deny);
  };
  const settings = valuesOfOption(args, ["--settings"], { variadic: false }).at(-1);
  if (settings !== undefined) addRulesOfSettings(settings);
  const settingSources = valuesOfOption(args, ["--setting-sources"], { variadic: false }).at(-1);
  const sources = settingSources === undefined ? allSettingSources : splitRules(settingSources);
  const settingsFiles = {
    user: path.join(os.homedir(), ".claude", "settings.json"),
    project: path.join(folder, ".claude", "settings.json"),
    local: path.join(folder, ".claude", "settings.local.json"),
  };
  for (const source of allSettingSources.filter((known) => sources.includes(known))) {
    addRulesOfSettings(settingsFiles[source]);
  }
  return { allow, deny };
}

const globPattern = (glob) =>
  new RegExp(`^${glob.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "s");

function parseRule(rule) {
  const opening = rule.indexOf("(");
  if (opening === -1 || !rule.endsWith(")")) return { toolPattern: rule, content: null };
  const toolPattern = rule.slice(0, opening);
  const content = rule.slice(opening + 1, -1);
  return { toolPattern, content: content === "" || content === "*" ? null : content };
}

function parameterRuleCovers(content, toolArguments) {
  const colon = content.indexOf(":");
  if (colon === -1) return false;
  const name = content.slice(0, colon).trim();
  const pattern = content.slice(colon + 1).trim();
  if (name === "" || pattern === "" || !Object.hasOwn(toolArguments, name)) return false;
  const value = toolArguments[name];
  return ["string", "number", "boolean"].includes(typeof value) && globPattern(pattern).test(String(value).trim());
}

function allowRuleCovers(rule, serverName, toolName) {
  const { toolPattern, content } = parseRule(rule);
  if (content !== null) return false;
  const serverPrefix = `mcp__${serverName}__`;
  const wholeServerRuleWorks = !serverName.includes("__") && !serverName.endsWith("_");
  return (wholeServerRuleWorks && toolPattern === `mcp__${serverName}`) ||
    (toolPattern.startsWith(serverPrefix) && globPattern(toolPattern.slice(serverPrefix.length)).test(toolName));
}

function namesCovered(toolPattern, toolNames) {
  const isCovered = (name) => (toolPattern.includes("*") ? globPattern(toolPattern).test(name) : toolPattern === name);
  return toolNames.some(isCovered);
}

function mcpToolCovered(toolPattern, serverName, toolName) {
  const fullName = `mcp__${serverName}__${toolName}`;
  return namesCovered(toolPattern, [fullName]) || fullName.startsWith(`${toolPattern}__`);
}

const resourceTool = (toolNames) => ({
  names: toolNames,
  isCoveredBy: (toolPattern) => namesCovered(toolPattern, toolNames),
});

const mcpTool = (serverName, toolName) => ({
  names: [`mcp__${serverName}__${toolName}`],
  isCoveredBy: (toolPattern) => mcpToolCovered(toolPattern, serverName, toolName),
});

function isDenied(rules, tool, toolArguments) {
  return rules.deny.some((rule) => {
    const { toolPattern, content } = parseRule(rule);
    if (content === null) return tool.isCoveredBy(toolPattern);
    return toolArguments !== undefined && tool.names.includes(toolPattern) &&
      parameterRuleCovers(content, toolArguments);
  });
}

function isToolAllowed(rules, serverName, toolName) {
  return rules.allow.some((rule) => allowRuleCovers(rule, serverName, toolName)) &&
    !isDenied(rules, mcpTool(serverName, toolName), undefined);
}

function isToolCallAllowed(rules, serverName, toolName, toolArguments) {
  return isToolAllowed(rules, serverName, toolName) &&
    !isDenied(rules, mcpTool(serverName, toolName), toolArguments ?? {});
}

const listingOfResources = {
  tool: resourceTool(["ListMcpResourcesTool", "ListMcpResources"]),
  argumentsOfWidestCall: () => ({}),
};
const readingOfResource = {
  tool: resourceTool(["ReadMcpResourceTool", "ReadMcpResource"]),
  argumentsOfWidestCall: (serverName, params) => ({ server: serverName, uri: params.uri }),
};
const resourceRequests = {
  "resources/list": listingOfResources,
  "resources/templates/list": listingOfResources,
  "resources/read": readingOfResource,
  "resources/subscribe": readingOfResource,
};

function isResourceRequestAllowed(rules, serverName, method, params) {
  if (!Object.hasOwn(resourceRequests, method)) return true;
  const { tool, argumentsOfWidestCall } = resourceRequests[method];
  return !isDenied(rules, tool, argumentsOfWidestCall(serverName, params));
}

const permissionsOfServer = (rules, serverName) => ({
  isToolAllowed: (toolName) => isToolAllowed(rules, serverName, toolName),
  isToolCallAllowed: (toolName, toolArguments) => isToolCallAllowed(rules, serverName, toolName, toolArguments),
  isResourceRequestAllowed: (method, params) => isResourceRequestAllowed(rules, serverName, method, params),
});

module.exports = { permissionRulesOf, permissionsOfServer };
