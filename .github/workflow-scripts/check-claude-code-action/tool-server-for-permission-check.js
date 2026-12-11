"use strict";
const readline = require("readline");

const [toolName, resourceUri] = process.argv.slice(2);
const answer = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize") {
    answer(id, {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: "tool-server-for-permission-check", version: "1" },
    });
  } else if (method === "tools/list") {
    answer(id, { tools: [{ name: toolName, inputSchema: { type: "object", properties: { text: {}, other: {} } } }] });
  } else if (method === "tools/call") {
    answer(id, { content: [{ type: "text", text: "called" }] });
  } else if (method === "resources/list") {
    answer(id, { resources: [{ uri: resourceUri, name: "resource" }] });
  } else if (method === "resources/read") {
    answer(id, { contents: [{ uri: params.uri, text: "read" }] });
  } else {
    answer(id, {});
  }
});
