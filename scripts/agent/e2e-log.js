import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

/** Vitest が指定するログ。記録できなくても、アプリの起動や終了は続ける。 */
export function logE2e(event, details = {}) {
  const file = process.env.HAYATE_E2E_LOG;
  if (!file) return;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), workerPid: process.pid, event, ...details }) + "\n");
  } catch (error) {
    console.warn(`Could not write E2E event ${event}: ${error.code}`);
  }
}
