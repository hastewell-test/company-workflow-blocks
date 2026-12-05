"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");

const largestJsonBytes = 4 * 1024 * 1024;
const largestLayerBytes = 512 * 1024 * 1024;
const largestUnpackedLayerBytes = 1024 * 1024 * 1024;
const wholeFetchTimeoutMs = 90 * 1000;
const mostRedirects = 5;
const runnerArchitecture = { x64: "amd64", arm64: "arm64" }[process.arch];
const elfMachines = { amd64: 62, arm64: 183 };
const indexTypes = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
];
const manifestTypes = [
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
];
const gzipLayerTypes = [
  "application/vnd.oci.image.layer.v1.tar+gzip",
  "application/vnd.docker.image.rootfs.diff.tar.gzip",
];
const tarLayerTypes = ["application/vnd.oci.image.layer.v1.tar"];
const referencePattern = new RegExp(
  "^([a-z0-9-]+(?:\\.[a-z0-9-]+)+(?::[0-9]+)?)/([a-z0-9]+(?:[._/-][a-z0-9]+)*)" +
    "(?::([A-Za-z0-9_][A-Za-z0-9_.-]{0,127}))?(?:@(sha256:[0-9a-f]{64}))?$",
);

const sha256 = (data) => `sha256:${crypto.createHash("sha256").update(data).digest("hex")}`;

function parseReference(reference) {
  const match = referencePattern.exec(reference);
  if (!match || (!match[3] && !match[4])) {
    throw new Error("the image's reference names no registry host, repository and tag or digest");
  }
  return { registry: match[1], repository: match[2], tag: match[3], digest: match[4] };
}

class Registry {
  constructor(parsedReference, deadline) {
    this.host = parsedReference.registry;
    this.base = `https://${parsedReference.registry}/v2/${parsedReference.repository}`;
    this.scope = `repository:${parsedReference.repository}:pull`;
    this.deadline = deadline;
    this.token = null;
  }

  signal() {
    const timeLeftMs = this.deadline - Date.now();
    if (timeLeftMs <= 0) throw new Error(`the fetch took longer than ${wholeFetchTimeoutMs / 1000} s`);
    return AbortSignal.timeout(Math.min(timeLeftMs, 30 * 1000));
  }

  async request(url, accept) {
    for (let redirects = 0; redirects <= mostRedirects; redirects++) {
      const headers = {};
      if (accept) headers.Accept = accept.join(", ");
      if (this.token && new URL(url).host === this.host) headers.Authorization = `Bearer ${this.token}`;
      const response = await fetch(url, { headers, redirect: "manual", signal: this.signal() });
      const location = response.headers.get("location");
      if ([301, 302, 303, 307, 308].includes(response.status) && location) {
        url = new URL(location, url).href;
        if (!url.startsWith("https://")) throw new Error("the registry redirected to an address without https");
        continue;
      }
      return response;
    }
    throw new Error("the registry redirected too often");
  }

  async get(apiPath, accept) {
    let response = await this.request(`${this.base}/${apiPath}`, accept);
    if (response.status === 401 && this.token === null) {
      await this.authenticate(response.headers.get("www-authenticate"));
      response = await this.request(`${this.base}/${apiPath}`, accept);
    }
    if (!response.ok) {
      const [kind, name] = apiPath.split("/");
      throw new Error(`the registry answered ${response.status} for ${kind} ${name}`);
    }
    return response;
  }

  async authenticate(challenge) {
    const match = /^Bearer\s+(.*)$/i.exec(challenge || "");
    if (!match) throw new Error("the registry asks for a sign-in other than an anonymous token");
    const challengeParameters = {};
    for (const [, key, value] of match[1].matchAll(/([A-Za-z]+)="([^"]*)"/g)) {
      challengeParameters[key.toLowerCase()] = value;
    }
    if (!challengeParameters.realm || !challengeParameters.realm.startsWith("https://")) {
      throw new Error("the registry's token service has no https address");
    }
    const url = new URL(challengeParameters.realm);
    if (challengeParameters.service) url.searchParams.set("service", challengeParameters.service);
    url.searchParams.set("scope", challengeParameters.scope || this.scope);
    const response = await fetch(url, { signal: this.signal() });
    if (!response.ok) throw new Error(`the registry's token service answered ${response.status}`);
    const body = JSON.parse((await readBody(response, largestJsonBytes)).toString("utf8"));
    this.token = body.token || body.access_token || null;
    if (!this.token) throw new Error("the registry's token service gave no token");
  }

  async blob(descriptor, largestBodyBytes, what) {
    if (!descriptor || !/^sha256:[0-9a-f]{64}$/.test(descriptor.digest || "")) {
      throw new Error(`${what} has no sha256 digest`);
    }
    if (!Number.isSafeInteger(descriptor.size) || descriptor.size < 0 || descriptor.size > largestBodyBytes) {
      throw new Error(`${what} is larger than ${largestBodyBytes} bytes or has no size`);
    }
    const body = await readBody(await this.get(`blobs/${descriptor.digest}`), largestBodyBytes);
    verifyAgainstDescriptor(body, descriptor, what);
    return body;
  }
}

async function readBody(response, largestBodyBytes) {
  const declaredLength = Number(response.headers.get("content-length"));
  if (declaredLength > largestBodyBytes) {
    throw new Error(`an answer of the registry is larger than ${largestBodyBytes} bytes`);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > largestBodyBytes) throw new Error(`an answer of the registry is larger than ${largestBodyBytes} bytes`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function verifyAgainstDescriptor(body, descriptor, what) {
  if (sha256(body) !== descriptor.digest) throw new Error(`${what} does not match its digest ${descriptor.digest}`);
  if (descriptor.size !== undefined && body.length !== descriptor.size) {
    throw new Error(`${what} does not have its size ${descriptor.size}`);
  }
}

function parseJson(body, what) {
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new Error(`${what} is not JSON`);
  }
}

function textOfTarField(field) {
  const end = field.indexOf(0);
  return field.subarray(0, end < 0 ? field.length : end).toString("utf8");
}

function* tarEntries(archive) {
  let offset = 0;
  let longName = null;
  let paxPath = null;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) return;
    if (header[124] & 0x80) throw new Error("a layer holds an entry too large for the unpacker");
    const size = parseInt(textOfTarField(header.subarray(124, 136)).trim() || "0", 8);
    if (!Number.isSafeInteger(size)) throw new Error("a layer holds an entry with a broken size");
    const type = header[156] === 0 ? "0" : String.fromCharCode(header[156]);
    let name = textOfTarField(header.subarray(0, 100));
    const isUstar = textOfTarField(header.subarray(257, 263)).startsWith("ustar");
    const prefix = isUstar ? textOfTarField(header.subarray(345, 500)) : "";
    if (prefix) name = `${prefix}/${name}`;
    const data = archive.subarray(offset + 512, offset + 512 + size);
    if (data.length < size) throw new Error("a layer's archive ends inside an entry");
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = textOfTarField(data);
      continue;
    }
    if (type === "x") {
      for (const record of data.toString("utf8").split("\n")) {
        const match = /^\d+ path=(.*)$/s.exec(record);
        if (match) paxPath = match[1];
      }
      continue;
    }
    if (type === "g" || type === "K") continue;
    yield { name: paxPath ?? longName ?? name, type, data };
    longName = null;
    paxPath = null;
  }
}

const clean = (name) => name.split("/").filter((part) => part !== "" && part !== ".").join("/");

function findInLayer(tar, target) {
  let found = null;
  let removed = false;
  const parts = target.split("/");
  const whiteouts = parts.map((_, index) => [...parts.slice(0, index), `.wh.${parts[index]}`].join("/"));
  const ancestors = parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
  const opaqueMark = "/.wh..wh..opq";
  for (const entry of tarEntries(tar)) {
    const name = clean(entry.name);
    if (name === target) found = entry;
    else if (whiteouts.includes(name)) removed = true;
    else if (name.endsWith(opaqueMark) && ancestors.includes(name.slice(0, -opaqueMark.length))) removed = true;
  }
  if (found) return found;
  return removed ? "removed" : null;
}

function whyNotRunnableOnRunner(programContent) {
  if (programContent.length < 64 || programContent.readUInt32BE(0) !== 0x7f454c46) return "is not an ELF program";
  if (programContent[4] !== 2 || programContent[5] !== 1) return "is not a 64-bit little-endian ELF program";
  if (programContent.readUInt16LE(0x12) !== elfMachines[runnerArchitecture]) {
    return `is not a program for ${runnerArchitecture}`;
  }
  const programHeadersOffset = Number(programContent.readBigUInt64LE(0x20));
  const programHeaderSize = programContent.readUInt16LE(0x36);
  const programHeaderCount = programContent.readUInt16LE(0x38);
  for (let index = 0; index < programHeaderCount; index++) {
    const at = programHeadersOffset + index * programHeaderSize;
    if (at + 4 > programContent.length) return "has a broken program header";
    if (programContent.readUInt32LE(at) === 3) {
      return "needs a dynamic loader and its libraries (it is not a static program)";
    }
  }
  return null;
}

function readCachedRecord(imageFolder) {
  try {
    const cachedRecord = JSON.parse(fs.readFileSync(path.join(imageFolder, "image.json"), "utf8"));
    if (!fs.statSync(path.join(imageFolder, "program")).isFile()) return null;
    return cachedRecord;
  } catch {
    return null;
  }
}

function manifestForRunner(index) {
  const chosen = (index.manifests || []).find((entry) => (
    entry.platform && entry.platform.os === "linux" && entry.platform.architecture === runnerArchitecture &&
    manifestTypes.includes(entry.mediaType)
  ));
  if (!chosen) throw new Error(`the image has no manifest for linux/${runnerArchitecture}`);
  if (!Number.isSafeInteger(chosen.size) || chosen.size > largestJsonBytes) {
    throw new Error("the manifest is too large or has no size");
  }
  return chosen;
}

async function fetchManifest(registry, parsedReference) {
  const tagOrDigest = parsedReference.digest || parsedReference.tag;
  let response = await registry.get(`manifests/${tagOrDigest}`, [...indexTypes, ...manifestTypes]);
  let body = await readBody(response, largestJsonBytes);
  if (parsedReference.digest) {
    verifyAgainstDescriptor(body, { digest: parsedReference.digest }, "the manifest that the reference names");
  }
  let manifest = parseJson(body, "the manifest");
  let digest = parsedReference.digest || sha256(body);
  let type = manifest.mediaType || (response.headers.get("content-type") || "").split(";")[0].trim();
  if (indexTypes.includes(type)) {
    const chosen = manifestForRunner(manifest);
    response = await registry.get(`manifests/${chosen.digest}`, manifestTypes);
    body = await readBody(response, largestJsonBytes);
    verifyAgainstDescriptor(body, chosen, `the manifest for linux/${runnerArchitecture}`);
    manifest = parseJson(body, "the manifest");
    digest = chosen.digest;
    type = manifest.mediaType || chosen.mediaType;
  }
  if (!manifestTypes.includes(type)) {
    throw new Error(`the registry's answer is not an image manifest (${type || "no type"})`);
  }
  return { manifest, digest };
}

async function fetchProgramFromLayers(registry, manifest, programPath) {
  const cleanedProgramPath = clean(programPath);
  const layers = Array.isArray(manifest.layers) ? manifest.layers : [];
  let checkedLayers = 0;
  for (let index = layers.length - 1; index >= 0; index--) {
    const layer = layers[index];
    const number = index + 1;
    const packed = await registry.blob(layer, largestLayerBytes, `layer ${number}`);
    checkedLayers++;
    let tar;
    if (gzipLayerTypes.includes(layer.mediaType)) {
      tar = zlib.gunzipSync(packed, { maxOutputLength: largestUnpackedLayerBytes });
    } else if (tarLayerTypes.includes(layer.mediaType)) {
      tar = packed;
    } else {
      throw new Error(`layer ${number} has a type that the unpacker does not read (${layer.mediaType})`);
    }
    const found = findInLayer(tar, cleanedProgramPath);
    if (found === "removed") throw new Error(`layer ${number} removes the program ${programPath}`);
    if (found) {
      if (found.type !== "0" && found.type !== "7") {
        throw new Error(`the program ${programPath} is a link or not a regular file in layer ${number}`);
      }
      return { data: found.data, layer: layer.digest, checkedLayers };
    }
  }
  throw new Error(`no layer holds the program ${programPath}`);
}

function recordOfConfig(config, reference, manifestDigest) {
  const entrypoint = Array.isArray(config.Entrypoint) ? config.Entrypoint.map(String) : [];
  const cmd = Array.isArray(config.Cmd) ? config.Cmd.map(String) : [];
  const programPath = entrypoint[0] ?? cmd[0];
  if (!programPath || !programPath.startsWith("/") || programPath.split("/").includes("..")) {
    throw new Error("the config's entrypoint names no absolute path of a program");
  }
  return {
    reference,
    manifestDigest,
    entrypoint: entrypoint.length ? entrypoint : [programPath],
    cmd: entrypoint.length ? cmd : cmd.slice(1),
  };
}

function cacheProgram(folder, imageFolder, programContent, cachedRecord) {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  fs.chmodSync(folder, 0o700);
  const newFolder = fs.mkdtempSync(path.join(folder, ".new-"));
  try {
    fs.writeFileSync(path.join(newFolder, "program"), programContent, { mode: 0o700 });
    fs.writeFileSync(path.join(newFolder, "image.json"), JSON.stringify(cachedRecord), { mode: 0o600 });
    fs.renameSync(newFolder, imageFolder);
  } catch (error) {
    fs.rmSync(newFolder, { recursive: true, force: true });
    const concurrentRecord = readCachedRecord(imageFolder);
    if (!concurrentRecord) throw error;
    return { cachedRecord: concurrentRecord, cachedByThisCall: false };
  }
  return { cachedRecord, cachedByThisCall: true };
}

async function fetchAndCacheProgram(parsedReference, reference, folder, imageFolder, log) {
  const registry = new Registry(parsedReference, Date.now() + wholeFetchTimeoutMs);
  const { manifest, digest } = await fetchManifest(registry, parsedReference);
  const configBody = await registry.blob(manifest.config, largestJsonBytes, "the config");
  const record = recordOfConfig(parseJson(configBody, "the config").config || {}, reference, digest);
  const programPath = record.entrypoint[0];

  const file = await fetchProgramFromLayers(registry, manifest, programPath);
  const reason = whyNotRunnableOnRunner(file.data);
  if (reason) throw new Error(`the program ${programPath} ${reason}, and only that one file is unpacked`);

  const { cachedRecord, cachedByThisCall } = cacheProgram(folder, imageFolder, file.data, record);
  if (cachedByThisCall) {
    log(
      `fetched the program of ${reference} for linux/${runnerArchitecture}: the manifest ${digest}, the config and ` +
        `${file.checkedLayers} layer(s) matched their sha256; ${programPath} (${file.data.length} bytes, a static ` +
        `ELF program, from the layer ${file.layer}) is cached for the job`,
    );
  }
  return cachedRecord;
}

async function fetchImageProgram(reference, folder, command, log) {
  if (!runnerArchitecture) throw new Error(`the relay does not know the runner's architecture ${process.arch}`);
  const parsedReference = parseReference(reference);
  const referenceHash = crypto.createHash("sha256").update(`${reference}\n${runnerArchitecture}`).digest("hex");
  const imageFolder = path.join(folder, referenceHash.slice(0, 32));
  let cachedRecord = readCachedRecord(imageFolder);
  if (cachedRecord) {
    log(`used the program of ${reference} that an earlier call cached (manifest ${cachedRecord.manifestDigest})`);
  } else {
    cachedRecord = await fetchAndCacheProgram(parsedReference, reference, folder, imageFolder, log);
  }
  return {
    programPath: path.join(imageFolder, "program"),
    args: [...cachedRecord.entrypoint.slice(1), ...(command ?? cachedRecord.cmd)],
    manifestDigest: cachedRecord.manifestDigest,
  };
}

module.exports = { fetchImageProgram };
