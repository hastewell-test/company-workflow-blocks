"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const claudeCodePath = path.resolve(process.argv[2]);
const toolRelayFolder = path.join(__dirname, "..", "..", "actions", "setup-claude-code-in-dev-container", "tool-relay");
const { permissionRulesOf, permissionsOfServer } = require(path.join(toolRelayFolder, "tool-permissions.js"));
const toolServerPath = path.join(__dirname, "tool-server-for-permission-check.js");
const scratchFolder = fs.mkdtempSync(path.join(os.tmpdir(), "tool-permissions-check-"));
const serverName = "check";
const toolName = "echo";
const fullToolName = `mcp__${serverName}__${toolName}`;
const resourceUri = "check://resource";
const claudeCodeRunsAtOnce = 4;
const claudeCodeRunTimeLimitMs = 120000;

const toolCall = (rule, toolArguments, ruleSource = "arguments") => (
  { rule, ruleSource, tool: fullToolName, input: toolArguments }
);
const resourceReading = (rule, ruleSource = "arguments") => (
  { rule, ruleSource, tool: "ReadMcpResourceTool", input: { server: serverName, uri: resourceUri } }
);
const resourceListing = (rule) => ({ rule, ruleSource: "arguments", tool: "ListMcpResourcesTool", input: {} });

const cases = [
  toolCall(`${fullToolName}(text:secret*)`, { text: "secret-x" }),
  toolCall(`${fullToolName}(text:secret*)`, { text: "other" }),
  toolCall(`${fullToolName}(text:secret*)`, { text: " secret-x" }),
  toolCall(`${fullToolName}(text:*-x)`, { text: "secret-x " }),
  toolCall(`${fullToolName}(text:secret*)`, { text: ["secret-x"] }),
  toolCall(`${fullToolName}(text:secret*)`, { text: { part: "secret-x" } }),
  toolCall(`${fullToolName}(text:secret*)`, { text: null }),
  toolCall(`${fullToolName}(text:true)`, { text: true }),
  toolCall(`${fullToolName}(other:5)`, { text: "a", other: 5 }),
  toolCall(`${fullToolName}( text : secret* )`, { text: "secret-x" }),
  toolCall(`${fullToolName}(text:se*)`, { text: "SECRET" }),
  toolCall(`${fullToolName}(text:*secret)`, { text: "a\nsecret" }),
  toolCall(`${fullToolName}(text:a\\*b)`, { text: "a\\xb" }),
  toolCall(`${fullToolName}(text:a\\*b)`, { text: "a*b" }),
  toolCall(`${fullToolName}(toString:*)`, { text: "a" }),
  toolCall(`${fullToolName}(note)`, { text: "a" }),
  toolCall(`${fullToolName}(te xt:a*)`, { text: "a" }),
  toolCall(`${fullToolName}(text:)`, { text: "" }),
  toolCall(`${fullToolName}(:a*)`, { text: "a" }),
  toolCall(`${fullToolName}( )`, { text: "a" }),
  toolCall(`${fullToolName}( * )`, { text: "a" }),
  toolCall(`mcp__${serverName}(text:secret*)`, { text: "secret-x" }),
  toolCall(`mcp__${serverName}__*(text:secret*)`, { text: "secret-x" }),
  toolCall(`mcp__${serverName}__ech*(text:secret*)`, { text: "secret-x" }),
  toolCall(`${fullToolName}(*)`, { text: "a" }),
  toolCall(`${fullToolName}()`, { text: "a" }),
  toolCall(fullToolName, { text: "a" }),
  toolCall(`${fullToolName}(text:secret*)`, { text: "secret-x" }, "settings"),
  toolCall(fullToolName, { text: "a" }, "settings"),
  resourceReading(`ReadMcpResourceTool(server:${serverName})`),
  resourceReading(`ReadMcpResourceTool(server: ${serverName.slice(0, 2)}* )`),
  resourceReading("ReadMcpResourceTool(uri:check://*)"),
  resourceReading("ReadMcpResourceTool(uri:other://*)"),
  resourceReading(`ReadMcpResource(server:${serverName})`),
  resourceReading(`ReadMcpResourceTool(server:${serverName})`, "settings"),
  resourceReading("ReadMcpResourceTool"),
  resourceListing(`ListMcpResourcesTool(server:${serverName})`),
  resourceListing("ListMcpResourcesTool"),
];

function claudeCodeArguments({ rule, ruleSource }) {
  const ruleArguments = ruleSource === "settings"
    ? ["--settings", JSON.stringify({ permissions: { deny: [rule] } })]
    : ["--disallowedTools", rule];
  return [
    "--allowedTools", fullToolName, "ReadMcpResourceTool", "ListMcpResourcesTool", ...ruleArguments,
    "--setting-sources", "",
  ];
}

function relayDecision(testCase) {
  const permissions = permissionsOfServer(permissionRulesOf(claudeCodeArguments(testCase), scratchFolder), serverName);
  if (testCase.tool === "ReadMcpResourceTool") {
    return { allowed: permissions.isResourceRequestAllowed("resources/read", { uri: resourceUri }) };
  }
  if (testCase.tool === "ListMcpResourcesTool") {
    return { allowed: permissions.isResourceRequestAllowed("resources/list", {}) };
  }
  const offered = permissions.isToolAllowed(toolName);
  return { offered, allowed: offered && permissions.isToolCallAllowed(toolName, testCase.input) };
}

function streamedAnswer(model, block) {
  const event = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const delta = block.type === "tool_use"
    ? { type: "input_json_delta", partial_json: JSON.stringify(block.input) }
    : { type: "text_delta", text: block.text };
  return new Response(
    [
      event("message_start", {
        message: {
          id: "message", type: "message", role: "assistant", model, content: [], stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      }),
      event("content_block_start", {
        index: 0, content_block: { ...block, ...(block.type === "tool_use" ? { input: {} } : { text: "" }) },
      }),
      event("content_block_delta", { index: 0, delta }),
      event("content_block_stop", { index: 0 }),
      event("message_delta", {
        delta: { stop_reason: block.type === "tool_use" ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 },
      }),
      event("message_stop", {}),
    ].join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function startFakeAnthropicApi() {
  const answersOfCases = new Map();
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (request.method !== "POST" || pathname !== "/v1/messages") return Response.json({}, { status: 404 });
      const caseNumber = Number(request.headers.get("x-api-key") ?? "");
      if (!Number.isInteger(caseNumber) || cases[caseNumber] === undefined) {
        return Response.json({ error: "the API key names no case" }, { status: 401 });
      }
      const testCase = cases[caseNumber];
      const { model, tools = [], messages } = await request.json();
      const toolIsOffered = tools.some((tool) => tool.name === testCase.tool);
      const lastContent = messages.at(-1).content;
      const toolResult = Array.isArray(lastContent)
        ? lastContent.find((block) => block.type === "tool_result")
        : undefined;
      const answers = answersOfCases.get(caseNumber) ?? { offered: false, allowed: false };
      answersOfCases.set(caseNumber, {
        offered: answers.offered || toolIsOffered,
        allowed: answers.allowed || (toolResult !== undefined && toolResult.is_error !== true),
      });
      return toolIsOffered && toolResult === undefined
        ? streamedAnswer(model, { type: "tool_use", id: "toolu_check", name: testCase.tool, input: testCase.input })
        : streamedAnswer(model, { type: "text", text: "Done." });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    answersOfCase: (caseNumber) => answersOfCases.get(caseNumber),
    stop: () => server.stop(true),
  };
}

async function claudeCodeDecision(testCase, caseNumber, fakeApi) {
  const folder = path.join(scratchFolder, `case-${caseNumber}`);
  const toolServersPath = path.join(folder, "tool-servers.json");
  fs.mkdirSync(folder);
  fs.writeFileSync(toolServersPath, JSON.stringify({
    mcpServers: { [serverName]: { command: process.execPath, args: [toolServerPath, toolName, resourceUri] } },
  }));
  const run = Bun.spawn(
    [
      claudeCodePath, "--print", "Use the tool.", "--mcp-config", toolServersPath, "--strict-mcp-config",
      ...claudeCodeArguments(testCase),
    ],
    {
      cwd: folder,
      env: {
        PATH: process.env.PATH, HOME: folder, ANTHROPIC_BASE_URL: fakeApi.url, ANTHROPIC_API_KEY: String(caseNumber),
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_UPDATES: "1", ENABLE_TOOL_SEARCH: "false",
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  let timedOut = false;
  const timeLimit = setTimeout(() => {
    timedOut = true;
    run.kill();
  }, claudeCodeRunTimeLimitMs);
  const outputs = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);
  const exitCode = await run.exited;
  clearTimeout(timeLimit);
  const output = outputs.join("").trim();
  if (timedOut) throw new Error(`Claude Code did not end within ${claudeCodeRunTimeLimitMs / 1000} seconds: ${output}`);
  if (exitCode !== 0) throw new Error(`Claude Code ended with exit code ${exitCode}: ${output}`);
  const answers = fakeApi.answersOfCase(caseNumber);
  if (answers === undefined) throw new Error(`Claude Code never asked the fake API: ${output}`);
  return testCase.tool === fullToolName ? answers : { allowed: answers.allowed };
}

async function inTurns(items, runsAtOnce, run) {
  const results = new Array(items.length);
  let next = 0;
  const runNext = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index], index).catch((error) => error);
    }
  };
  await Promise.all(Array.from({ length: runsAtOnce }, runNext));
  return results;
}

const describeDecision = ({ offered, allowed }) => [
  ...(offered === undefined ? [] : [offered ? "offered the tool" : "hid the tool"]),
  allowed ? "let the call through" : "refused the call",
].join(" and ");

async function main() {
  const relayDecisions = cases.map(relayDecision);
  const fakeApi = startFakeAnthropicApi();
  let claudeCodeDecisions;
  try {
    claudeCodeDecisions = await inTurns(
      cases, claudeCodeRunsAtOnce, (testCase, caseNumber) => claudeCodeDecision(testCase, caseNumber, fakeApi),
    );
  } finally {
    fakeApi.stop();
    fs.rmSync(scratchFolder, { recursive: true, force: true });
  }
  let failures = 0;
  cases.forEach((testCase, caseNumber) => {
    const description = `deny rule ${testCase.rule} from the ${testCase.ruleSource}, ${testCase.tool} called with ` +
      JSON.stringify(testCase.input);
    const claudeCode = claudeCodeDecisions[caseNumber];
    const relay = relayDecisions[caseNumber];
    if (claudeCode instanceof Error) {
      failures++;
      console.log(`✗ ${description}: ${claudeCode.message}`);
    } else if (describeDecision(claudeCode) !== describeDecision(relay)) {
      failures++;
      console.log(`✗ ${description}: Claude Code ${describeDecision(claudeCode)},` +
        ` but the tool relay ${describeDecision(relay)}`);
    } else {
      console.log(`✓ ${description}: Claude Code and the tool relay both ${describeDecision(relay)}`);
    }
  });
  if (failures > 0) {
    console.log(
      `${failures} case(s) failed: the tool relay does not read permission rules like the pinned Claude Code`,
    );
    process.exit(1);
  }
}

main().catch((error) => {
  console.log(error.stack ?? error.message);
  process.exit(1);
});
