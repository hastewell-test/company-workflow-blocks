"use strict";
const { spawn } = require("child_process");
const { readMessagesForServerScript, writeAnswersForClaudeCodeScript } = require("./bridge-scripts.js");
const { secretVariablesIn, nameOfSecretIn } = require("../secret-detection/secret-detection.js");
const {
  parseMessage, isRequest, isResponse, nameOfCalledTool, toolErrorAnswer, forEachLine,
} = require("./tool-protocol-messages.js");

const fieldsOfMessages = ["jsonrpc", "id", "method", "params", "result", "error"];
const checkedFieldsOfParams = {
  "tools/call": ["name", "arguments"],
  "resources/read": ["uri"],
  "resources/subscribe": ["uri"],
};
const caseFolded = (field) => field.toLowerCase().replaceAll("\u017f", "s");

function reasonToRefuse(message) {
  if (message === null) return "it is not a JSON-RPC message";
  if (Array.isArray(message)) return "it is a batch of messages, and the relay takes them one by one";
  const unknownField = Object.keys(message).find((field) => !fieldsOfMessages.includes(field));
  if (unknownField !== undefined) return `it has the field ${unknownField}, which JSON-RPC messages do not have`;
  if (!Object.hasOwn(checkedFieldsOfParams, message.method)) return null;
  const checkedFields = checkedFieldsOfParams[message.method];
  if (typeof message.params?.[checkedFields[0]] !== "string") return `its params have no ${checkedFields[0]}`;
  const lookalikeField = Object.keys(message.params).find((field) => (
    !checkedFields.includes(field) && checkedFields.includes(caseFolded(field))
  ));
  if (lookalikeField !== undefined) return `its params have the field ${lookalikeField}`;
  return null;
}

function connectToolServerToBridge({
  name, instance, server, callFolderName, callFolder, devContainer, containerWorkspaceFolder, variableNamePatterns,
  permissions, serverProcesses, log: relayLog,
}) {
  const log = (text) => relayLog(`${name}: ${text}`);
  const secrets = [
    ...secretVariablesIn(process.env, variableNamePatterns),
    ...secretVariablesIn(server.env, variableNamePatterns),
  ];
  const { Interceptor } = server;
  const interceptor = Interceptor
    ? new Interceptor({ parentFolder: callFolder, devContainer, containerWorkspaceFolder, secrets, log })
    : null;
  const env = { ...(server.onlyOwnEnv ? {} : process.env), ...server.env, ...interceptor?.variablesForServer() };
  const pipes = `${callFolderName}/${name}.${instance}`;

  const serverProcess = spawn(server.command, server.args, {
    env,
    cwd: interceptor?.folder ?? callFolder,
    stdio: ["pipe", "pipe", "pipe"],
  });
  serverProcesses.add(serverProcess);
  const fromClient = devContainer.run(readMessagesForServerScript, [pipes], ["ignore", "pipe", "ignore"]);
  const toClient = devContainer.run(writeAnswersForClaudeCodeScript, [pipes], ["pipe", "ignore", "ignore"]);
  serverProcess.stdin.on("error", () => {});
  toClient.stdin.on("error", () => {});
  serverProcess.stderr.on("data", (text) => log(String(text).trimEnd()));

  let clientLineQueue = Promise.resolve();
  let serverLineQueue = Promise.resolve();
  const inOrder = (queue, handle) => queue.then(handle).catch((error) => log(error.message));
  const sendToClient = (line) => toClient.stdin.write(`${line}\n`);
  const sendToServer = (line) => serverProcess.stdin.write(`${line}\n`);

  function answerRequestsWithError(message, text) {
    const error = { code: -32600, message: text };
    const answers = [message].flat().filter(isRequest).map(({ id }) => ({ jsonrpc: "2.0", id, error }));
    if (answers.length > 0) sendToClient(JSON.stringify(Array.isArray(message) ? answers : answers[0]));
  }

  async function passToServer(message) {
    const refusal = reasonToRefuse(message);
    if (refusal) {
      log(`refused a message: ${refusal}`);
      answerRequestsWithError(message, `could not pass on the message, because ${refusal}`);
      return;
    }
    const tool = nameOfCalledTool(message);
    if (tool !== undefined && !permissions.isToolCallAllowed(tool, message.params.arguments)) {
      log(`refused the tool ${tool}, which the repository does not allow`);
      if (isRequest(message)) {
        sendToClient(toolErrorAnswer(message.id, `the repository does not allow the tool ${tool}`));
      }
      return;
    }
    if (!permissions.isResourceRequestAllowed(message.method, message.params)) {
      log(`refused ${message.method}, which the repository does not allow`);
      answerRequestsWithError(message, `could not pass on ${message.method}, because the repository does not allow it`);
      return;
    }
    const handled = interceptor ? await interceptor.handleMessageFromClient(message) : null;
    if (handled?.answerForClient) sendToClient(handled.answerForClient);
    else sendToServer(handled?.lineForServer ?? JSON.stringify(message));
  }

  function withAllowedToolsOnly(message) {
    const tools = message.result.tools.filter(
      (tool) => typeof tool?.name === "string" && permissions.isToolAllowed(tool.name),
    );
    const hidden = message.result.tools.length - tools.length;
    if (hidden > 0) log(`hid ${hidden} tool(s) that the repository does not allow`);
    return { ...message, result: { ...message.result, tools } };
  }

  async function passToClient(serverLine) {
    const serverMessage = parseMessage(serverLine);
    const isToolList = isResponse(serverMessage) && Array.isArray(serverMessage.result?.tools);
    const message = isToolList ? withAllowedToolsOnly(serverMessage) : serverMessage;
    const line = isToolList ? JSON.stringify(message) : serverLine;
    const answer = interceptor ? await interceptor.handleMessageFromServer(message, line) : line;
    const secret = nameOfSecretIn(answer, secrets);
    if (secret) {
      log(`held back an answer with the value of ${secret}`);
      const id = message?.id ?? null;
      const error = { code: -32603, message: "could not pass on the answer, because it held the value of a secret" };
      if (id !== null) sendToClient(JSON.stringify({ jsonrpc: "2.0", id, error }));
      return;
    }
    sendToClient(answer);
  }

  const endConnection = () => {
    serverProcesses.delete(serverProcess);
    serverLineQueue.then(() => {
      toClient.stdin.end();
      interceptor?.removeFolder();
    });
  };

  forEachLine(
    fromClient.stdout,
    (line) => {
      const message = parseMessage(line);
      if (message?.method === "notifications/cancelled") {
        interceptor?.stopWaitingForCancelledToolCall(message.params?.requestId);
      }
      clientLineQueue = inOrder(clientLineQueue, () => passToServer(message));
    },
    () => { clientLineQueue.then(() => serverProcess.stdin.end()); },
  );
  forEachLine(
    serverProcess.stdout,
    (line) => { serverLineQueue = inOrder(serverLineQueue, () => passToClient(line)); },
  );
  serverProcess.on("error", (error) => {
    log(`could not start (${error.code ?? error.message})`);
    endConnection();
  });
  serverProcess.on("close", (code, signal) => {
    log(code === null ? `ended by ${signal}` : `ended with exit code ${code}`);
    endConnection();
  });
}

module.exports = { connectToolServerToBridge };
