#!/usr/bin/env node
/**
 * Copies LiveKit's prebuilt web E2EE worker from `node_modules/livekit-client/dist/`
 * into `apps/mobile/public/` (or an explicit destination directory passed as argv[2])
 * so Expo web export and Metro serve `/livekit-client.e2ee.worker.mjs`.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKER_FILENAME = 'livekit-client.e2ee.worker.mjs';
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(scriptDir, '..');
const workspaceRoot = path.resolve(appRoot, '../..');

function resolveWorkerSource() {
  const candidates = [
    path.join(workspaceRoot, 'node_modules', 'livekit-client', 'dist', WORKER_FILENAME),
    path.join(appRoot, 'node_modules', 'livekit-client', 'dist', WORKER_FILENAME),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  const require = createRequire(import.meta.url);
  return require.resolve(`livekit-client/dist/${WORKER_FILENAME}`);
}

const source = resolveWorkerSource();
const targetDir = process.argv[2] ? path.resolve(appRoot, process.argv[2]) : path.join(appRoot, 'public');
const target = path.join(targetDir, WORKER_FILENAME);

fs.mkdirSync(targetDir, { recursive: true });
fs.copyFileSync(source, target);
console.log(`copy-livekit-worker: copied ${WORKER_FILENAME} -> ${path.relative(workspaceRoot, target)}`);
