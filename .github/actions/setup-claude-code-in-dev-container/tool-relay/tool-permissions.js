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
  if (opening === -1 || !rule.endsWith(")")) return { toolPattern: rule, parameter: null };
  const toolPattern = rule.slice(0, opening);
  const inside = rule.slice(opening + 1, -1);
  if (inside === "" || inside === "*") return { toolPattern, parameter: null };
  const parameter = /^\s*([^:\s]+)\s*:\s*(.*?)\s*$/.exec(inside);
  return { toolPattern, parameter: parameter ? { name: parameter[1], value: parameter[2] } : { name: null } };
}

function allowRuleCovers(rule, serverName, toolName) {
  const { toolPattern, parameter } = parseRule(rule);
  if (parameter) return false;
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

function isDenied(rules, isCovered, toolArguments) {
  return rules.deny.some((rule) => {
    const { toolPattern, parameter } = parseRule(rule);
    if (!isCovered(toolPattern)) return false;
    if (!parameter || parameter.name === null) return true;
    if (toolArguments === undefined) return false;
    const isObject = toolArguments !== null && typeof toolArguments === "object" && !Array.isArray(toolArguments);
    const value = isObject && Object.hasOwn(toolArguments, parameter.name) ? toolArguments[parameter.name] : undefined;
    return ["string", "number", "boolean"].includes(typeof value) && globPattern(parameter.value).test(String(value));
  });
}

function isToolAllowed(rules, serverName, toolName) {
  return rules.allow.some((rule) => allowRuleCovers(rule, serverName, toolName)) &&
    !isDenied(rules, (toolPattern) => mcpToolCovered(toolPattern, serverName, toolName), undefined);
}

function isToolCallAllowed(rules, serverName, toolName, toolArguments) {
  return isToolAllowed(rules, serverName, toolName) &&
    !isDenied(rules, (toolPattern) => mcpToolCovered(toolPattern, serverName, toolName), toolArguments ?? {});
}

const resourceTools = {
  "resources/list": ["ListMcpResourcesTool", "ListMcpResources"],
  "resources/templates/list": ["ListMcpResourcesTool", "ListMcpResources"],
  "resources/read": ["ReadMcpResourceTool", "ReadMcpResource"],
  "resources/subscribe": ["ReadMcpResourceTool", "ReadMcpResource"],
};

function isResourceRequestAllowed(rules, serverName, method, params) {
  const toolNames = resourceTools[method];
  if (!toolNames) return true;
  const toolArguments = { server: serverName, ...(typeof params?.uri === "string" && { uri: params.uri }) };
  return !isDenied(rules, (toolPattern) => namesCovered(toolPattern, toolNames), toolArguments);
}

const permissionsOfServer = (rules, serverName) => ({
  isToolAllowed: (toolName) => isToolAllowed(rules, serverName, toolName),
  isToolCallAllowed: (toolName, toolArguments) => isToolCallAllowed(rules, serverName, toolName, toolArguments),
  isResourceRequestAllowed: (method, params) => isResourceRequestAllowed(rules, serverName, method, params),
});

module.exports = { permissionRulesOf, permissionsOfServer };
