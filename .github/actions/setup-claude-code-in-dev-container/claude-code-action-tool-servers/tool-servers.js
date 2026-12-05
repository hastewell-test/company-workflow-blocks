"use strict";
const path = require("path");
const { fetchImageProgram } = require("../tool-relay/image-program.js");
const { CommitStaging } = require("./commit-staging.js");
const { JobLogDelivery } = require("./job-log-delivery.js");

const githubServerImage = /^ghcr\.io\/github\/github-mcp-server[:@]/;
const folderOfClaudeCodeAction = `${process.env.GITHUB_ACTION_PATH}/`;
const nameOfGithubServerOfClaudeCodeAction = "github";
const toolServersOfClaudeCodeAction = {
  "github-comment-server": null,
  "github-inline-comment-server": null,
  "github-file-ops-server": CommitStaging,
  "github-actions-server": JobLogDelivery,
};

const toolServerError = (name, reason) => new Error(`could not relay the tool server ${name}, because ${reason}`);

function parseDockerRun(args) {
  if (args[0] !== "run") return { error: "its docker command is not run" };
  const variableNames = [];
  let index = 1;
  for (; index < args.length && args[index].startsWith("-"); index++) {
    if (["-i", "--interactive", "--rm"].includes(args[index])) continue;
    if (["-e", "--env"].includes(args[index]) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(args[index + 1] ?? "")) {
      variableNames.push(args[++index]);
      continue;
    }
    return { error: `its docker run has the option ${args[index].split("=")[0]}, which the relay does not follow` };
  }
  if (index >= args.length) return { error: "its docker run names no image" };
  return { image: args[index], variableNames, command: index + 1 < args.length ? args.slice(index + 1) : null };
}

async function howToRunGithubServerOutside(name, server, args, fetchedToolServerProgramsFolder, log) {
  const dockerRun = parseDockerRun(args);
  if (dockerRun.error) throw toolServerError(name, dockerRun.error);
  if (!githubServerImage.test(dockerRun.image)) {
    throw toolServerError(name, `its image ${dockerRun.image} is not the tool server image of GitHub`);
  }
  let fetchedProgram;
  try {
    fetchedProgram = await fetchImageProgram(dockerRun.image, fetchedToolServerProgramsFolder, dockerRun.command, log);
  } catch (error) {
    throw toolServerError(name, `the program of ${dockerRun.image} could not be fetched (${error.message})`);
  }
  const env = {};
  for (const variable of dockerRun.variableNames) {
    const value = Object.hasOwn(server.env ?? {}, variable) ? server.env[variable] : process.env[variable];
    if (value !== undefined) env[variable] = String(value);
  }
  log(`moved the server ${name} out of the dev container, as the program of ${dockerRun.image}`);
  return {
    kind: "github-mcp-server",
    command: fetchedProgram.programPath,
    args: fetchedProgram.args,
    env,
    onlyOwnEnv: true,
    Interceptor: null,
  };
}

function howToRunClaudeCodeActionServerOutside(name, server, args, log) {
  const scripts = args.filter((arg) => arg.startsWith(`${folderOfClaudeCodeAction}src/mcp/`) && arg.endsWith(".ts"));
  const kind = scripts.length === 1 ? path.basename(scripts[0], ".ts") : null;
  if (!kind || !Object.hasOwn(toolServersOfClaudeCodeAction, kind) || !/bun$/.test(server.command)) {
    throw toolServerError(
      name,
      "the relay does not know this tool server of Claude Code Action, which may have changed",
    );
  }
  const replacedVariable = toolServersOfClaudeCodeAction[kind]?.replacedVariable;
  if (replacedVariable && !Object.hasOwn(server.env ?? {}, replacedVariable)) {
    throw toolServerError(
      name,
      `Claude Code Action no longer gives it the setting ${replacedVariable}, which the relay replaces`,
    );
  }
  log(`moved the server ${name} out of the dev container`);
  return {
    kind, command: server.command, args, env: server.env ?? {}, onlyOwnEnv: false,
    Interceptor: toolServersOfClaudeCodeAction[kind],
  };
}

async function howToRunServerOutside(name, server, { fetchedToolServerProgramsFolder, log }) {
  if (!process.env.GITHUB_ACTION_PATH) {
    throw new Error(
      "could not relay the tool servers, because GITHUB_ACTION_PATH is not set, " +
        "so the relay cannot tell which of them come from Claude Code Action",
    );
  }
  const args = Array.isArray(server.args) ? server.args.map(String) : [];
  const isDocker = server.command === "docker";
  const isGithubServer = isDocker && (
    name === nameOfGithubServerOfClaudeCodeAction || githubServerImage.test(parseDockerRun(args).image ?? "")
  );
  const isOfClaudeCodeAction = args.some((arg) => arg.startsWith(folderOfClaudeCodeAction));
  if (!isGithubServer && !isOfClaudeCodeAction) return undefined;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw toolServerError(name, "its name cannot be used in a path");
  return isGithubServer
    ? howToRunGithubServerOutside(name, server, args, fetchedToolServerProgramsFolder, log)
    : howToRunClaudeCodeActionServerOutside(name, server, args, log);
}

module.exports = { howToRunServerOutside };
