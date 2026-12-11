"use strict";

function logEntry(texts, ...values) {
  if (!Array.isArray(texts?.raw)) {
    throw new TypeError("could not write a log entry, because it was not given as a tagged template");
  }
  return texts.reduce((entry, text, index) => `${entry}${JSON.stringify(values[index - 1])}${text}`);
}

const logWritingTo = (writeLogEntry) => (texts, ...values) => writeLogEntry(logEntry(texts, ...values));

module.exports = { logEntry, logWritingTo };
