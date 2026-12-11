"use strict";
const fs = require("fs");
const path = require("path");
const { jsonEscaped } = require("../secret-detection/secret-detection.js");
const { isResponse, nameOfCalledTool, toolErrorAnswer } = require("../tool-relay/tool-protocol-messages.js");

const outsideRepositoryErrorText = (givenPath) => `Path '${givenPath}' resolves outside the repository root`;

function reasonToRefuseLookedUpFiles(files, givenPaths, includeContent) {
  for (const [index, file] of files.entries()) {
    if (file.kind === "outside") return outsideRepositoryErrorText(givenPaths[index]);
    if (file.kind === "other" && includeContent) return `Path '${givenPaths[index]}' is neither a file nor a folder`;
  }
  return null;
}

class CommitStaging {
  static replacedVariable = "REPO_DIR";

  constructor({ parentFolder, devContainer, containerWorkspaceFolder, log }) {
    this.folder = fs.mkdtempSync(path.join(parentFolder, "commit-staging-"));
    this.devContainer = devContainer;
    this.containerWorkspaceFolder = path.posix.resolve(containerWorkspaceFolder);
    this.log = log;
    this.toolCallInProgress = null;
  }

  variablesForServer() {
    return { [CommitStaging.replacedVariable]: this.folder };
  }

  removeStagedFiles() {
    for (const entry of fs.readdirSync(this.folder)) {
      fs.rmSync(path.join(this.folder, entry), { recursive: true, force: true });
    }
  }

  pathsInRepository(givenPaths) {
    const absolutePathsInDevContainer = givenPaths.map(
      (given) => path.posix.resolve(this.containerWorkspaceFolder, given),
    );
    const pathsRelativeToRepository = [];
    for (const [index, absolutePathInDevContainer] of absolutePathsInDevContainer.entries()) {
      if (
        absolutePathInDevContainer !== this.containerWorkspaceFolder &&
        !absolutePathInDevContainer.startsWith(`${this.containerWorkspaceFolder}/`)
      ) {
        return { error: outsideRepositoryErrorText(givenPaths[index]) };
      }
      pathsRelativeToRepository.push(absolutePathInDevContainer.slice(this.containerWorkspaceFolder.length + 1) || ".");
    }
    return { absolutePathsInDevContainer, pathsRelativeToRepository };
  }

  writeStagedFiles(files, stagedPaths, includeContent) {
    files.forEach((file, index) => {
      if (file.kind === "folder") {
        fs.mkdirSync(stagedPaths[index], { recursive: true });
      } else if (file.kind === "file" && includeContent) {
        fs.mkdirSync(path.dirname(stagedPaths[index]), { recursive: true });
        fs.writeFileSync(stagedPaths[index], file.content, { mode: file.executable ? 0o755 : 0o644 });
      }
    });
  }

  prepareParentsOfStagedPaths(files, stagedPaths) {
    files.forEach((file, index) => {
      try {
        const stagedParent = path.dirname(stagedPaths[index]);
        if (file.kind === "below-file") fs.writeFileSync(stagedParent, "", { flag: "wx" });
        else fs.mkdirSync(stagedParent, { recursive: true });
      } catch {}
    });
  }

  async stageFilesOfCall(tool, givenPaths) {
    this.removeStagedFiles();
    const inRepository = this.pathsInRepository(givenPaths);
    if (inRepository.error) return { error: inRepository.error };
    const includeContent = tool === "commit_files";
    const lookedUp = await this.devContainer.lookUpFiles(
      this.containerWorkspaceFolder,
      inRepository.absolutePathsInDevContainer,
      includeContent,
    );
    if (lookedUp.error) return { error: lookedUp.error };
    const refusal = reasonToRefuseLookedUpFiles(lookedUp.files, givenPaths, includeContent);
    if (refusal) return { error: refusal };
    const stagedPaths = inRepository.pathsRelativeToRepository.map(
      (pathRelativeToRepository) => path.join(this.folder, pathRelativeToRepository),
    );
    this.writeStagedFiles(lookedUp.files, stagedPaths, includeContent);
    this.prepareParentsOfStagedPaths(lookedUp.files, stagedPaths);
    this.log`staged ${givenPaths.length} path(s) for ${tool}`;
    return { pathsRelativeToRepository: inRepository.pathsRelativeToRepository };
  }

  async handleMessageFromClient(message) {
    if (message?.method === "notifications/cancelled") {
      this.stopWaitingForCancelledToolCall(message.params?.requestId);
      return null;
    }
    const tool = nameOfCalledTool(message);
    if (tool !== "commit_files" && tool !== "delete_files") return null;
    const pathsArgumentName = tool === "commit_files" ? "files" : "paths";
    const givenPaths = message.params.arguments?.[pathsArgumentName];
    if (!Array.isArray(givenPaths) || givenPaths.some((given) => typeof given !== "string")) return null;
    if (this.toolCallInProgress) await this.toolCallInProgress.answered;
    let staged;
    try {
      staged = await this.stageFilesOfCall(tool, givenPaths);
    } catch (stagingError) {
      staged = { error: `the files could not be staged (${stagingError.code ?? stagingError.message})` };
    }
    if (staged.error) {
      this.log`refused ${tool}, because ${staged.error}`;
      return { answerForClient: toolErrorAnswer(message.id, staged.error) };
    }
    if (message.id !== undefined && message.id !== null) {
      let markAnswered;
      const answered = new Promise((resolve) => { markAnswered = resolve; });
      this.toolCallInProgress = { id: message.id, answered, markAnswered };
    }
    const rewrittenArguments = { ...message.params.arguments, [pathsArgumentName]: staged.pathsRelativeToRepository };
    const rewrittenMessage = { ...message, params: { ...message.params, arguments: rewrittenArguments } };
    return { lineForServer: JSON.stringify(rewrittenMessage) };
  }

  handleMessageFromServer(message, line) {
    if (!this.toolCallInProgress || !isResponse(message) || message.id !== this.toolCallInProgress.id) return line;
    this.stopWaitingForToolCallInProgress();
    return line.replaceAll(jsonEscaped(this.folder), jsonEscaped(this.containerWorkspaceFolder));
  }

  stopWaitingForCancelledToolCall(id) {
    if (this.toolCallInProgress && id === this.toolCallInProgress.id) {
      this.log`stopped waiting for a cancelled tool call`;
      this.stopWaitingForToolCallInProgress();
    }
  }

  stopWaitingForToolCallInProgress() {
    this.removeStagedFiles();
    this.toolCallInProgress.markAnswered();
    this.toolCallInProgress = null;
  }

  removeFolder() {
    fs.rmSync(this.folder, { recursive: true, force: true });
  }
}

module.exports = { CommitStaging };
