"use strict";
const { runToolRelay } = require("../tool-relay/relay.js");
const { howToRunServerOutside } = require("./tool-servers.js");

runToolRelay(howToRunServerOutside);
