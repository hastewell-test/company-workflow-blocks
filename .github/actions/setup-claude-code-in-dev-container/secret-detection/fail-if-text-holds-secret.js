"use strict";
const fs = require("fs");
const { secretVariablesIn, nameOfSecretIn } = require("./secret-detection.js");

const [textDescription, namesOfSecretVariables, namesOfVariablesForClaudeCode] = process.argv.slice(2);
const secrets = secretVariablesIn(process.env, {
  namesOfSecretVariables: new RegExp(namesOfSecretVariables),
  namesOfVariablesForClaudeCode: new RegExp(namesOfVariablesForClaudeCode),
});
const secret = nameOfSecretIn(fs.readFileSync(0, "utf8"), secrets);
if (secret) {
  console.error(`Could not copy ${textDescription} into the dev container, because it holds the value of ${secret}.`);
  process.exit(1);
}
