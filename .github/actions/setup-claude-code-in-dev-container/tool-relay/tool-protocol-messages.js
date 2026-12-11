"use strict";

function parseMessage(line) {
  try {
    const message = JSON.parse(line);
    return message && typeof message === "object" ? message : null;
  } catch {
    return null;
  }
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const isIdOfMessage = (id) => typeof id === "string" || typeof id === "number" || id === null;

const isResponse = (message) =>
  isObject(message) && !Object.hasOwn(message, "method") && message.id !== undefined && message.id !== null;

const isRequest = (message) =>
  isObject(message) && Object.hasOwn(message, "method") && message.id !== undefined && message.id !== null;

function reasonMessageBreaksJsonRpc(message) {
  const has = (field) => Object.hasOwn(message, field);
  if (message.jsonrpc !== "2.0") return "its jsonrpc is not 2.0";
  if (has("id") && !isIdOfMessage(message.id)) return "its id is neither a string, a number nor null";
  if (has("method")) {
    if (typeof message.method !== "string") return "its method is not a string";
    if (has("result") || has("error")) return "it has a method and also a result or an error";
    if (has("params") && (message.params === null || typeof message.params !== "object")) {
      return "its params are neither an object nor an array";
    }
    return null;
  }
  if (!has("id")) return "it has neither a method nor an id";
  if (has("params")) return "it is an answer with params";
  if (has("result") === has("error")) return "it is an answer without exactly one of result and error";
  if (has("error") && !(isObject(message.error) && Number.isInteger(message.error.code) &&
    typeof message.error.message === "string")) {
    return "its error lacks a whole-number code or a text message";
  }
  return null;
}

const nameOfCalledTool = (message) => message?.method === "tools/call" ? message.params?.name : undefined;

const toolErrorAnswer = (id, text) => JSON.stringify({
  jsonrpc: "2.0",
  id,
  result: { content: [{ type: "text", text: `Error: ${text}` }], error: text, isError: true },
});

function forEachLine(stream, onLine, onEnd) {
  let rest = "";
  stream.setEncoding("utf8");
  stream.on("data", (text) => {
    const lines = (rest + text).split("\n");
    rest = lines.pop();
    for (const line of lines) if (line) onLine(line);
  });
  stream.on("end", () => {
    if (rest) onLine(rest);
    if (onEnd) onEnd();
  });
}

module.exports = {
  parseMessage, isObject, isResponse, isRequest, reasonMessageBreaksJsonRpc, nameOfCalledTool, toolErrorAnswer,
  forEachLine,
};
