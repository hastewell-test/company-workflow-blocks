"use strict";

function parseMessage(line) {
  try {
    const message = JSON.parse(line);
    return message && typeof message === "object" ? message : null;
  } catch {
    return null;
  }
}

const isResponse = (message) =>
  message !== null && !Array.isArray(message) && !message.method && message.id !== undefined && message.id !== null;

const isRequest = (message) =>
  message !== null && typeof message === "object" && !Array.isArray(message) && Boolean(message.method) &&
  message.id !== undefined && message.id !== null;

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

module.exports = { parseMessage, isResponse, isRequest, nameOfCalledTool, toolErrorAnswer, forEachLine };
