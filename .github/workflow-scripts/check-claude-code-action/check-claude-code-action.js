"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { PassThrough } = require("stream");
const { spawnSync } = require("child_process");

const actionFolder = path.resolve(process.argv[2]);
if (process.env.CLAUDE_CODE_ACTION_CHECK_HOME !== os.homedir()) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "claude-code-action-check-home-"));
  const env = { ...process.env, HOME: home, CLAUDE_CODE_ACTION_CHECK_HOME: home };
  const check = spawnSync(process.execPath, [__filename, actionFolder], { env, stdio: "inherit" });
  fs.rmSync(home, { recursive: true, force: true });
  process.exit(check.status ?? 1);
}
const actionsFolder = path.join(__dirname, "..", "..", "actions");
const setupActionFolder = path.join(actionsFolder, "setup-claude-code-in-dev-container");
const reportFailureActionFolder = path.join(actionsFolder, "report-failure-in-unfinished-claude-comment");
const wrapperPath = path.join(setupActionFolder, "claude-code-wrapper.sh");
const scratchFolder = fs.mkdtempSync(path.join(os.tmpdir(), "claude-code-action-check-"));
const containerWorkspaceFolder = "/workspace";
const containerHomeFolder = "/home/claude";
const fakeToken = "fake-github-token";
const jobLogText = "the log of job 42\n";
const pictureBytes = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const pictureGuid = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const claudeBot = { login: "claude[bot]", type: "Bot" };
const allowedTools = [
  "mcp__github_comment__update_claude_comment",
  "mcp__github_inline_comment__create_inline_comment",
  "mcp__github_file_ops__commit_files",
  "mcp__github_file_ops__delete_files",
  "mcp__github_ci__get_ci_status",
  "mcp__github_ci__get_workflow_run_details",
  "mcp__github_ci__download_job_log",
  "mcp__github__get_me",
];

process.env.GITHUB_ACTION_PATH = actionFolder;
process.env.GITHUB_SERVER_URL = "https://github.com";
process.env.DEFAULT_WORKFLOW_TOKEN = fakeToken;

const requireRelayModule = (file) => require(path.join(setupActionFolder, "tool-relay", file));
const { howToRunServerOutside } = require(
  path.join(setupActionFolder, "claude-code-action-tool-servers", "tool-servers.js"),
);
const { bridgeToolServers } = requireRelayModule("tool-server-bridging.js");
const { connectToolServerToBridge } = requireRelayModule("tool-server-connection.js");
const { readMessagesForServerScript, writeAnswersForClaudeCodeScript } = requireRelayModule("bridge-scripts.js");
const { parseMessage, forEachLine } = requireRelayModule("tool-protocol-messages.js");
const { permissionRulesOf, permissionsOfServer } = requireRelayModule("tool-permissions.js");

function wrapperSetting(name) {
  const match = new RegExp(`^${name}=(.*)$`, "m").exec(fs.readFileSync(wrapperPath, "utf8"));
  if (!match) throw new Error(`the wrapper has no setting ${name}`);
  return match[1].replace(/^'(.*)'$/, "$1").replaceAll("$HOME", os.homedir());
}

const variableNamePatterns = {
  namesOfSecretVariables: new RegExp(wrapperSetting("names_of_secret_variables")),
  namesOfVariablesForClaudeCode: new RegExp(wrapperSetting("names_of_variables_for_claude_code")),
};

function startFakeGithub() {
  const requests = [];
  const comments = { issue: [], review: [] };
  const plainText = { headers: { "content-type": "text/plain" } };
  const commentWithId = (kind, pathname) => comments[kind].find((comment) => pathname.endsWith(`/${comment.id}`));
  const addComment = (kind, body) => {
    const comment = { id: 100 + comments.issue.length + comments.review.length, user: claudeBot, body: body.body };
    comments[kind].push(comment);
    return Response.json(comment, { status: 201 });
  };
  const answers = [
    ["GET", /\/git\/ref\/heads\//, () => Response.json({ object: { sha: "base-commit" } })],
    ["GET", /\/git\/commits\//, () => Response.json({ sha: "base-commit", tree: { sha: "base-tree" } })],
    ["POST", /\/git\/blobs$/, () => Response.json({ sha: "new-blob" })],
    ["POST", /\/git\/trees$/, () => Response.json({ sha: "new-tree" })],
    ["POST", /\/git\/commits$/, () => Response.json({ sha: "new-commit", author: { name: "a", date: "d" } })],
    ["PATCH", /\/git\/refs\/heads\//, () => Response.json({})],
    ["GET", /\/actions\/runs$/, () => Response.json({ total_count: 0, workflow_runs: [] })],
    ["GET", /\/actions\/jobs\/42\/logs$/, () => new Response(jobLogText, plainText)],
    ["POST", /\/issues\/1\/comments$/, (pathname, body) => addComment("issue", body)],
    ["POST", /\/pulls\/1\/comments\/\d+\/replies$/, (pathname, body) => addComment("review", body)],
    ["GET", /\/issues\/1\/comments$/, () => Response.json(comments.issue)],
    ["GET", /\/pulls\/1\/comments$/, () => Response.json(comments.review)],
    ["GET", /\/issues\/comments\/\d+$/, (pathname) => Response.json(commentWithId("issue", pathname))],
    ["GET", /\/pulls\/comments\/\d+$/, (pathname) => Response.json(commentWithId("review", pathname))],
    ["PATCH", /\/(issues|pulls)\/comments\/\d+$/, (pathname, body) => Response.json({ id: 1, ...body })],
  ];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const body = request.method === "GET" ? null : await request.json().catch(() => null);
      requests.push({ method: request.method, pathname, body });
      const answer = answers.find(([method, pattern]) => method === request.method && pattern.test(pathname));
      return answer ? answer[2](pathname, body) : Response.json({ message: "Not Found" }, { status: 404 });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, requests, comments, stop: () => server.stop(true) };
}

function writeFakeClaudeCode() {
  const callsFolder = path.join(scratchFolder, "claude-code-calls");
  const fakePath = path.join(scratchFolder, "claude");
  fs.mkdirSync(callsFolder);
  fs.writeFileSync(
    fakePath,
    [
      "#!/bin/sh",
      `env -0 > "${callsFolder}/$$.env"`,
      `printf '%s\\0' "$@" > "${callsFolder}/$$"`,
      '[ "$1" = plugin ] && exit 0',
      "exit 1",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const readList = (file) => fs.readFileSync(path.join(callsFolder, file), "utf8").split("\0").slice(0, -1);
  const calls = () => fs.readdirSync(callsFolder).filter((file) => !file.endsWith(".env")).map((file) => ({
    args: readList(file),
    env: Object.fromEntries(readList(`${file}.env`).map((entry) => {
      const separator = entry.indexOf("=");
      return [entry.slice(0, separator), entry.slice(separator + 1)];
    })),
  }));
  return { fakePath, calls };
}

class FakeDevContainer {
  constructor(workspaceFolder) {
    this.workspaceFolder = workspaceFolder;
    this.homeFiles = new Map();
    this.messagesForServer = new PassThrough();
    this.answersForClaudeCode = new PassThrough();
  }

  run(script) {
    if (script === readMessagesForServerScript) return { stdout: this.messagesForServer };
    if (script === writeAnswersForClaudeCodeScript) return { stdin: this.answersForClaudeCode };
    throw new Error("the relay ran a script that the check does not fake");
  }

  async lookUpFiles(allowedRootFolder, files, withContent) {
    return {
      files: files.map((file) => {
        const local = path.join(this.workspaceFolder, path.posix.relative(allowedRootFolder, file));
        const stat = fs.statSync(local);
        if (stat.isDirectory()) return { kind: "folder" };
        const executable = (stat.mode & 0o100) !== 0;
        return { kind: "file", executable, ...(withContent && { content: fs.readFileSync(local) }) };
      }),
    };
  }

  async writeFileInHome(folder, file, content) {
    const pathInDevContainer = path.posix.join(containerHomeFolder, folder, file);
    this.homeFiles.set(pathInDevContainer, Buffer.from(content));
    return pathInDevContainer;
  }
}

function connectThroughRelay(name, server, permissionRules, devContainer, serverProcesses) {
  expect(server, `the relay did not take ${name} out of the dev container`);
  const answers = new Map();
  forEachLine(devContainer.answersForClaudeCode, (line) => {
    const message = parseMessage(line);
    answers.get(message?.id)?.(message);
  });
  connectToolServerToBridge({
    name, instance: "0123456789abcdef", server, callFolderName: path.basename(scratchFolder), callFolder: scratchFolder,
    devContainer, containerWorkspaceFolder, variableNamePatterns, serverProcesses, writeLogEntry: () => {},
    permissions: permissionsOfServer(permissionRules, name),
  });
  let nextId = 1;
  const send = (message) => devContainer.messagesForServer.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`${name} did not answer ${method} within 30 seconds`)), 30_000);
    answers.set(id, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    send({ id, method, params });
  });
  return {
    async start() {
      await request("initialize", {
        protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "1" },
      });
      send({ method: "notifications/initialized" });
    },
    async listTools() {
      const answer = await request("tools/list", {});
      if (answer.error) throw new Error(`tools/list failed: ${JSON.stringify(answer.error)}`);
      return answer.result.tools;
    },
    async callTool(toolName, args) {
      const answer = await request("tools/call", { name: toolName, arguments: args });
      if (answer.error || answer.result?.isError) {
        throw new Error(`${toolName} failed: ${JSON.stringify(answer.error ?? answer.result.content)}`);
      }
      return answer.result.content[0].text;
    },
  };
}

function toolServersInArguments(args) {
  const servers = {};
  for (const [index, arg] of args.entries()) {
    const prefix = "--mcp-config=";
    const value = arg === "--mcp-config" ? args[index + 1] : arg.startsWith(prefix) ? arg.slice(prefix.length) : null;
    if (value === null || value === undefined) continue;
    const text = value.trimStart().startsWith("{") ? value : fs.readFileSync(value, "utf8");
    Object.assign(servers, JSON.parse(text).mcpServers);
  }
  return servers;
}

function expect(condition, failure) {
  if (!condition) throw new Error(failure);
}

async function main() {
  const fakeGithub = startFakeGithub();
  process.env.GITHUB_API_URL = fakeGithub.url;
  const fakeClaudeCode = writeFakeClaudeCode();
  const workspaceFolder = path.join(scratchFolder, "workspace");
  fs.mkdirSync(path.join(workspaceFolder, "docs"), { recursive: true });
  fs.writeFileSync(path.join(workspaceFolder, "docs", "note.txt"), "a note\n");
  fs.writeFileSync(path.join(workspaceFolder, "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
  const serverProcesses = new Set();
  let failures = 0;
  let servers = {};
  let permissionRules = { allow: [], deny: [] };
  let serversToRunOutside = {};

  async function check(description, run) {
    try {
      await run();
      console.log(`✓ ${description}`);
    } catch (error) {
      failures++;
      console.log(`✗ ${description}: ${error.message}`);
    }
  }

  await check("Claude Code gets the action's tool servers in its --mcp-config arguments", async () => {
    const { prepareMcpConfig } = await import(`${actionFolder}/src/mcp/install-mcp-server.ts`);
    const { parseSdkOptions } = await import(`${actionFolder}/base-action/src/parse-sdk-options.ts`);
    const { query } = await import(Bun.resolveSync("@anthropic-ai/claude-agent-sdk", actionFolder));
    const config = await prepareMcpConfig({
      githubToken: fakeToken, owner: "owner", repo: "repo", branch: "claude/branch", baseBranch: "main",
      claudeCommentId: "1", mode: "tag",
      allowedTools,
      context: { isPR: true, entityNumber: 1, eventName: "issue_comment", inputs: { useCommitSigning: true } },
    });
    const { sdkOptions } = parseSdkOptions({
      claudeArgs: `--mcp-config '${config.replace(/'/g, "'\\''")}' --allowedTools "${allowedTools.join(",")}"`,
      pathToClaudeCodeExecutable: fakeClaudeCode.fakePath,
    });
    try {
      for await (const message of query({ prompt: "check", options: sdkOptions })) void message;
    } catch {}
    const call = fakeClaudeCode.calls().find(({ args }) => args.some((arg) => arg.startsWith("--mcp-config")));
    expect(call, "the Agent SDK did not start the executable with --mcp-config");
    expect(
      call.env.GITHUB_ACTION_PATH === actionFolder,
      "the executable does not get GITHUB_ACTION_PATH, which the relay needs to find the action's tool servers",
    );
    servers = toolServersInArguments(call.args);
    permissionRules = permissionRulesOf(call.args, workspaceFolder);
    expect(
      allowedTools.every((tool) => permissionRules.allow.includes(tool)),
      "the executable does not get the allowed tools in a form that the relay reads",
    );
    const names = ["github_comment", "github_file_ops", "github_inline_comment", "github_ci", "github"];
    const missing = names.filter((name) => !Object.hasOwn(servers, name));
    expect(missing.length === 0, `the arguments miss the tool servers ${missing.join(", ")}`);
  });

  for (const [name, server] of Object.entries(servers)) {
    await check(`The relay takes the tool server ${name} out of the dev container`, async () => {
      const bridged = await bridgeToolServers(
        JSON.stringify({ mcpServers: { [name]: server } }), path.basename(scratchFolder), howToRunServerOutside,
        { fetchedToolServerProgramsFolder: path.join(scratchFolder, "programs"), log: () => {} },
      );
      expect(Object.hasOwn(bridged.serversToRunOutside, name), "the relay would leave it in the dev container");
      serversToRunOutside[name] = bridged.serversToRunOutside[name];
    });
  }

  await check("Commits send the files that the relay staged", async () => {
    const devContainer = new FakeDevContainer(workspaceFolder);
    const server = serversToRunOutside.github_file_ops;
    const client = connectThroughRelay("github_file_ops", server, permissionRules, devContainer, serverProcesses);
    await client.start();
    const files = ["docs/note.txt", `${containerWorkspaceFolder}/run.sh`];
    await client.callTool("commit_files", { files, message: "m" });
    const tree = fakeGithub.requests.findLast((request) => request.pathname.endsWith("/git/trees"))?.body?.tree ?? [];
    const note = tree.find((entry) => entry.path === "docs/note.txt");
    const script = tree.find((entry) => entry.path === "run.sh");
    expect(note?.content === "a note\n", "the commit does not hold docs/note.txt with its content");
    expect(script?.mode === "100755", "the commit does not hold run.sh as an executable file");
    await client.callTool("delete_files", { paths: ["docs/note.txt"], message: "m" });
    const deletion = fakeGithub.requests.findLast((request) => request.pathname.endsWith("/git/trees"))?.body?.tree;
    expect(
      deletion?.length === 1 && deletion[0].path === "docs/note.txt" && deletion[0].sha === null,
      "the deletion does not remove docs/note.txt",
    );
  });

  await check("Job logs are copied into the dev container", async () => {
    const devContainer = new FakeDevContainer(workspaceFolder);
    const client = connectThroughRelay(
      "github_ci", serversToRunOutside.github_ci, permissionRules, devContainer, serverProcesses,
    );
    await client.start();
    const answer = JSON.parse(await client.callTool("download_job_log", { job_id: 42 }));
    expect(
      devContainer.homeFiles.get(answer.path)?.toString() === jobLogText,
      "the answer does not name a copy of the job log in the dev container",
    );
  });

  await check("GitHub's tool server starts from its fetched program and offers only the allowed tools", async () => {
    const devContainer = new FakeDevContainer(workspaceFolder);
    const client = connectThroughRelay(
      "github", serversToRunOutside.github, permissionRules, devContainer, serverProcesses,
    );
    await client.start();
    const tools = await client.listTools();
    expect(
      tools.length === 1 && tools[0].name === "get_me",
      `the relay offers the tools ${tools.map((tool) => tool.name).join(", ") || "none"} instead of only get_me`,
    );
    const refusal = await client.callTool("search_users", { query: "check" }).then(
      () => null,
      (error) => error.message,
    );
    expect(refusal?.includes("does not allow the tool search_users"), "the relay passes on a tool that is not allowed");
  });

  await check("Claude Code settings are written where the wrapper reads them", async () => {
    const { setupClaudeCodeSettings } = await import(`${actionFolder}/base-action/src/setup-claude-code-settings.ts`);
    await setupClaudeCodeSettings('{"checked": true}');
    const settingsPath = wrapperSetting("runner_claude_code_settings_path");
    expect(
      fs.existsSync(settingsPath) && JSON.parse(fs.readFileSync(settingsPath, "utf8")).checked === true,
      `the settings are not in ${settingsPath}`,
    );
  });

  await check("Plugin marketplaces are added through the Claude Code executable", async () => {
    const { installPlugins } = await import(`${actionFolder}/base-action/src/install-plugins.ts`);
    const marketplaceFolder = path.join(scratchFolder, "marketplace");
    fs.mkdirSync(marketplaceFolder);
    await installPlugins(marketplaceFolder, "", fakeClaudeCode.fakePath);
    expect(
      fakeClaudeCode.calls().some(
        ({ args }) => args.slice(0, 4).join(" ") === `plugin marketplace add ${marketplaceFolder}`,
      ),
      "the executable was not called with plugin marketplace add and the folder",
    );
  });

  await check("Pictures of comments are saved where the wrapper reads them", async () => {
    const { downloadCommentImages } = await import(`${actionFolder}/src/github/utils/image-downloader.ts`);
    const pictureUrl = `${process.env.GITHUB_SERVER_URL}/user-attachments/assets/${pictureGuid}`;
    const signedUrl = `https://private-user-images.githubusercontent.com/1/picture-${pictureGuid}.png?jwt=x`;
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => (
      String(url) === signedUrl ? new Response(pictureBytes) : realFetch(url, options)
    );
    let saved;
    try {
      saved = await downloadCommentImages(
        { rest: { issues: { getComment: async () => ({ data: { body_html: `<img src="${signedUrl}">` } }) } } },
        "owner",
        "repo",
        [{ type: "issue_comment", id: "1", body: `![picture](${pictureUrl})` }],
      );
    } finally {
      globalThis.fetch = realFetch;
    }
    const picturePath = [...saved.values()][0];
    const savedBytes = picturePath ? fs.readFileSync(picturePath) : null;
    if (picturePath) {
      fs.rmSync(picturePath, { force: true });
      if (fs.readdirSync(path.dirname(picturePath)).length === 0) fs.rmdirSync(path.dirname(picturePath));
    }
    expect(
      picturePath && path.dirname(picturePath) === wrapperSetting("runner_pictures_folder") &&
        savedBytes?.equals(pictureBytes),
      `the picture is not saved in ${wrapperSetting("runner_pictures_folder")}`,
    );
  });

  for (const [eventName, kind, entityPayload] of [
    ["issue_comment", "issue", { issue: { number: 1 }, comment: { id: 5 } }],
    ["pull_request_review_comment", "review", { pull_request: { number: 1 }, comment: { id: 5 } }],
  ]) {
    const description = `Claude's unfinished comment of a stopped run gets the action's failure message (${eventName})`;
    await check(description, async () => {
      const { createOctokit } = await import(`${actionFolder}/src/github/api/client.ts`);
      const { createInitialComment } = await import(`${actionFolder}/src/github/operations/comments/create-initial.ts`);
      const { createCommentBody, createJobRunLink } = await import(
        `${actionFolder}/src/github/operations/comments/common.ts`
      );
      const { updateCommentBody } = await import(`${actionFolder}/src/github/operations/comment-logic.ts`);
      const runId = "123";
      const linkToRun = createJobRunLink("owner", "repo", runId);
      fakeGithub.comments.issue = [];
      fakeGithub.comments.review = [];
      process.env.GITHUB_OUTPUT = path.join(scratchFolder, "github-output");
      const startedComment = await createInitialComment(createOctokit(fakeToken).rest, {
        eventName, runId, entityNumber: 1, isPR: kind === "review", payload: entityPayload,
        repository: { owner: "owner", repo: "repo" }, inputs: { useStickyComment: false },
      });
      const progressComment = {
        id: 12, user: claudeBot, body: `### Todo\n- [x] Read the files\n- [ ] Write the change\n\n${linkToRun}`,
      };
      fakeGithub.comments[kind].push(
        progressComment,
        { id: 13, user: { login: "someone", type: "User" }, body: `> ${createCommentBody(linkToRun)}` },
        { id: 14, user: claudeBot, body: createCommentBody(createJobRunLink("owner", "repo", "999")) },
      );
      const unfinishedComments = [startedComment, progressComment];
      const eventPath = path.join(scratchFolder, `${eventName}.json`);
      fs.writeFileSync(eventPath, JSON.stringify({ action: "created", ...entityPayload }));
      const firstRequest = fakeGithub.requests.length;
      const report = Bun.spawn(
        ["bash", path.join(reportFailureActionFolder, "report-failure-in-unfinished-claude-comment.sh")],
        {
          env: {
            ...process.env, GITHUB_ACTION_PATH: reportFailureActionFolder, CLAUDE_CODE_ACTION_PATH: actionFolder,
            GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: "owner/repo",
            GITHUB_RUN_ID: runId, GITHUB_ACTOR: "someone", GITHUB_TOKEN: fakeToken,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const output = `${await new Response(report.stdout).text()}${await new Response(report.stderr).text()}`;
      expect(await report.exited === 0, `the report failed: ${output}`);
      const updates = fakeGithub.requests.slice(firstRequest).filter((request) => request.method === "PATCH");
      const commentsPath = kind === "review" ? "/repos/owner/repo/pulls/comments" : "/repos/owner/repo/issues/comments";
      const updateOf = (comment) => updates.find((update) => update.pathname === `${commentsPath}/${comment.id}`);
      expect(
        updates.length === unfinishedComments.length && unfinishedComments.every(updateOf),
        `the report changed ${updates.map((update) => update.pathname).join(", ") || "nothing"} instead of only the` +
          " unfinished comments of the stopped run",
      );
      for (const comment of unfinishedComments) {
        const expectedBody = updateCommentBody({
          currentBody: comment.body, actionFailed: true, executionDetails: null,
          jobUrl: `${process.env.GITHUB_SERVER_URL}/owner/repo/actions/runs/${runId}`,
        });
        const body = updateOf(comment).body?.body;
        expect(body === expectedBody, `comment ${comment.id} did not get the action's failure message: ${body}`);
        expect(
          !body.includes(linkToRun) && !/Claude Code is working/.test(body),
          `the failure message of comment ${comment.id} still reads as unfinished: ${body}`,
        );
      }
    });
  }

  for (const serverProcess of serverProcesses) serverProcess.kill();
  fakeGithub.stop();
  fs.rmSync(scratchFolder, { recursive: true, force: true });
  if (failures > 0) {
    console.log(
      `${failures} check(s) failed: Claude Code Action does not fit the wrapper, the tool relay and the failure report` +
        " as they are",
    );
    process.exit(1);
  }
}

main().catch((error) => {
  console.log(error.stack ?? error.message);
  process.exit(1);
});
