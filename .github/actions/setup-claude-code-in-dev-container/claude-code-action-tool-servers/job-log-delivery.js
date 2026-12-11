"use strict";
const fs = require("fs");
const path = require("path");
const { largestFileBytes } = require("../tool-relay/dev-container.js");
const { nameOfSecretIn } = require("../secret-detection/secret-detection.js");
const { isResponse, nameOfCalledTool, toolErrorAnswer } = require("../tool-relay/tool-protocol-messages.js");

const jobLogsFolderInHome = ".claude-code-wrapper/job-logs";

function pathInToolAnswer(message) {
  try {
    return JSON.parse(message.result.content[0].text)?.path;
  } catch {
    return undefined;
  }
}

function readJobLog(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) return { refusal: "the job log is not a regular file" };
    if (stat.size > largestFileBytes) return { refusal: `the job log is larger than ${largestFileBytes} bytes` };
    return { content: fs.readFileSync(file) };
  } catch (error) {
    return { refusal: `the job log could not be read (${error.code ?? error.message})` };
  }
}

function answerNamingCopy(message, pathInDevContainer, size) {
  const text = JSON.stringify({ path: pathInDevContainer, size_bytes: size }, null, 2);
  const [first, ...others] = message.result.content;
  return JSON.stringify({ ...message, result: { ...message.result, content: [{ ...first, text }, ...others] } });
}

class JobLogDelivery {
  static replacedVariable = "RUNNER_TEMP";

  constructor({ parentFolder, devContainer, secrets, log }) {
    this.folder = fs.mkdtempSync(path.join(parentFolder, "job-logs-"));
    this.devContainer = devContainer;
    this.secrets = secrets;
    this.log = log;
    this.jobOfToolCall = new Map();
  }

  variablesForServer() {
    return { [JobLogDelivery.replacedVariable]: this.folder };
  }

  async handleMessageFromClient(message) {
    if (nameOfCalledTool(message) === "download_job_log" && message.id !== undefined && message.id !== null) {
      this.jobOfToolCall.set(JSON.stringify(message.id), message.params.arguments?.job_id);
    }
    return null;
  }

  stopWaitingForCancelledToolCall(id) {
    this.jobOfToolCall.delete(JSON.stringify(id));
  }

  async handleMessageFromServer(message, line) {
    const call = isResponse(message) ? JSON.stringify(message.id) : undefined;
    if (!this.jobOfToolCall.has(call)) return line;
    const job = this.jobOfToolCall.get(call);
    this.jobOfToolCall.delete(call);
    const file = Number.isSafeInteger(job) ? path.join(this.folder, "github-ci-logs", `job-${job}.log`) : null;
    try {
      return await this.deliver(message, line, file);
    } finally {
      if (file && ![...this.jobOfToolCall.values()].includes(job)) fs.rmSync(file, { force: true });
    }
  }

  async deliver(message, line, file) {
    const refuse = (reason) => {
      this.log`refused the job log, because ${reason}`;
      return toolErrorAnswer(message.id, reason);
    };
    if (!message.result || message.result.isError) return line;
    if (!file || pathInToolAnswer(message) !== file) {
      return refuse("the CI tool's answer does not name the job log where it is expected");
    }
    const jobLog = readJobLog(file);
    if (jobLog.refusal) return refuse(jobLog.refusal);
    const secret = nameOfSecretIn(jobLog.content, this.secrets);
    if (secret) return refuse(`the job log holds the value of ${secret}`);
    const pathInDevContainer = await this.devContainer.writeFileInHome(
      jobLogsFolderInHome,
      path.basename(file),
      jobLog.content,
    );
    if (!pathInDevContainer) return refuse("the job log could not be copied into the dev container");
    this.log`copied a job log of ${jobLog.content.length} bytes into the dev container`;
    return answerNamingCopy(message, pathInDevContainer, jobLog.content.length);
  }

  removeFolder() {
    fs.rmSync(this.folder, { recursive: true, force: true });
  }
}

module.exports = { JobLogDelivery };
