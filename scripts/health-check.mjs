#!/usr/bin/env node
// =============================================================================
// Instagram MCP Server — Cross-Platform Health Check (Pure Node.js ESM)
// Checks Node.js version, dist/index.js, environment readiness (without
// printing any secrets), and optionally pings the HTTP /health endpoint.
// Exits 0 when healthy, 1 on failure.
// =============================================================================

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DIST_ENTRY = path.join(REPO_ROOT, 'dist', 'index.js');
const ENV_FILE = path.join(REPO_ROOT, '.env');
const PID_FILE = path.join(REPO_ROOT, '.data', 'instagram-mcp.pid');
const MIN_NODE_MAJOR = 20;

const args = new Set(process.argv.slice(2));
const JSON_OUTPUT = args.has('--json');
const FORCE_HTTP_CHECK = args.has('--http');

/**
 * Parse a .env file into a key-value map without modifying process.env
 * and without ever logging secret values.
 */
function parseEnvFile(filePath) {
  const result = {};
  if (!fs.existsSync(filePath)) {
    return result;
  }
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function getEffectiveEnv(fileEnv) {
  return { ...fileEnv, ...process.env };
}

function isProcessRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function checkDaemonPid() {
  if (!fs.existsSync(PID_FILE)) {
    return { running: false, pid: null };
  }
  const raw = fs.readFileSync(PID_FILE, 'utf8').trim();
  const pid = Number.parseInt(raw, 10);
  if (Number.isNaN(pid)) {
    return { running: false, pid: null };
  }
  return { running: isProcessRunning(pid), pid };
}

async function pingHttpHealth(host, port) {
  const probeHost = host === '0.0.0.0' || host === '::' || !host ? '127.0.0.1' : host;
  const url = `http://${probeHost}:${port}/health`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return {
      ok: response.ok,
      status: response.status,
      url,
      body,
    };
  } catch (err) {
    return {
      ok: false,
      status: null,
      url,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function main() {
  const checks = [];
  let healthy = true;

  // 1. Node.js version check
  const nodeVersion = process.versions.node;
  const nodeMajor = Number.parseInt(nodeVersion.split('.')[0] ?? '0', 10);
  const nodeOk = nodeMajor >= MIN_NODE_MAJOR;
  checks.push({
    name: 'node_version',
    ok: nodeOk,
    detail: `v${nodeVersion} (minimum v${MIN_NODE_MAJOR})`,
  });
  if (!nodeOk) {
    healthy = false;
  }

  // 2. Build artifact check
  const distExists = fs.existsSync(DIST_ENTRY);
  checks.push({
    name: 'dist_entrypoint',
    ok: distExists,
    detail: distExists ? 'dist/index.js present' : 'dist/index.js missing (run npm run build)',
  });
  if (!distExists) {
    healthy = false;
  }

  // 3. Environment readiness (never prints secret values)
  const envFileExists = fs.existsSync(ENV_FILE);
  const fileEnv = parseEnvFile(ENV_FILE);
  const env = getEffectiveEnv(fileEnv);

  const hasAppId = Boolean(env.INSTAGRAM_APP_ID);
  const hasAppSecret = Boolean(env.INSTAGRAM_APP_SECRET);
  const encKey = env.TOKEN_ENCRYPTION_KEY ?? '';
  const hasValidEncKey = /^[0-9a-fA-F]{64}$/.test(encKey);
  const hasRedirectUri = Boolean(env.INSTAGRAM_REDIRECT_URI);
  const httpHost = env.HTTP_HOST || '127.0.0.1';
  const httpPort = Number.parseInt(env.HTTP_PORT || '8000', 10) || 8000;
  const transport = env.MCP_TRANSPORT || 'stdio';
  const isNonLoopback = httpHost !== '127.0.0.1' && httpHost !== 'localhost' && httpHost !== '::1';
  const hasHttpAuthToken = Boolean(env.MCP_HTTP_AUTH_TOKEN);

  const envWarnings = [];
  if (!envFileExists) {
    envWarnings.push('.env file not found (using process environment / defaults)');
  }
  if (!hasAppId) {
    envWarnings.push('INSTAGRAM_APP_ID is not set');
  }
  if (!hasAppSecret) {
    envWarnings.push('INSTAGRAM_APP_SECRET is not set');
  }
  if (!encKey) {
    envWarnings.push('TOKEN_ENCRYPTION_KEY is not set');
  } else if (!hasValidEncKey) {
    envWarnings.push('TOKEN_ENCRYPTION_KEY is not a valid 64-character hex string');
  }
  if (!hasRedirectUri) {
    envWarnings.push('INSTAGRAM_REDIRECT_URI is not set');
  }
  if (isNonLoopback && !hasHttpAuthToken) {
    envWarnings.push('HTTP_HOST is non-loopback but MCP_HTTP_AUTH_TOKEN is not set');
  }

  checks.push({
    name: 'environment',
    ok: true,
    detail:
      envWarnings.length === 0
        ? `Ready (transport=${transport}, all core credentials configured)`
        : `Partial readiness (transport=${transport}): ${envWarnings.join('; ')}`,
    warnings: envWarnings,
  });

  // 4. Optional HTTP /health probe
  const daemon = checkDaemonPid();
  const shouldProbeHttp =
    FORCE_HTTP_CHECK || daemon.running || transport === 'http' || transport === 'oauth';

  if (shouldProbeHttp) {
    const httpResult = await pingHttpHealth(httpHost, httpPort);
    const probeRequired = FORCE_HTTP_CHECK || daemon.running;
    if (!httpResult.ok && probeRequired) {
      healthy = false;
    }
    checks.push({
      name: 'http_health',
      ok: httpResult.ok,
      required: probeRequired,
      detail: httpResult.ok
        ? `GET ${httpResult.url} -> ${httpResult.status}`
        : `GET ${httpResult.url} failed (${httpResult.error ?? `HTTP ${httpResult.status}`})${
            probeRequired ? '' : ' [server not currently running]'
          }`,
    });
  }

  if (JSON_OUTPUT) {
    console.log(JSON.stringify({ healthy, daemon, checks }, null, 2));
  } else {
    console.log('Instagram MCP Server — Health Check');
    console.log('===================================');
    for (const check of checks) {
      const icon = check.ok ? 'PASS' : check.required === false ? 'WARN' : 'FAIL';
      console.log(`[${icon}] ${check.name}: ${check.detail}`);
    }
    if (daemon.running) {
      console.log(`[INFO] daemon: running (PID ${daemon.pid})`);
    }
    console.log(`Overall status: ${healthy ? 'HEALTHY' : 'UNHEALTHY'}`);
  }

  process.exit(healthy ? 0 : 1);
}

main().catch((err) => {
  console.error('[FAIL] Unexpected health-check error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
