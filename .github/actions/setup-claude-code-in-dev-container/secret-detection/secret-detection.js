"use strict";

const secretVariablesIn = (env, { namesOfSecretVariables, namesOfVariablesForClaudeCode }) => (
  Object.entries(env).filter(([name, value]) => (
    namesOfSecretVariables.test(name) && !namesOfVariablesForClaudeCode.test(name) &&
    typeof value === "string" && value.length >= 8
  ))
);

const jsonEscaped = (value) => JSON.stringify(value).slice(1, -1);

const nameOfSecretIn = (content, secrets) =>
  secrets.find(([, value]) => content.includes(value) || content.includes(jsonEscaped(value)))?.[0];

module.exports = { secretVariablesIn, nameOfSecretIn, jsonEscaped };
