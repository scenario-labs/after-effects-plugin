"use strict";
// Checks that GitHub Pages serves the version a Publish site run built:
// .github/workflows/pages.yml runs it after the deploy, because a deploy that
// reports success does not prove it. On 2026-12-30 the run of the release
// 0.2.1 built and deployed 0.2.1 and passed, and Pages still served 0.2.0 more
// than a minute later, until the workflow was run again.
//
// It reads download/latest.json at the Pages address, not through
// after-effects.scenario.com, whose proxy reads the same file on every request.
//
//   node tools/release/check-live.js <pages-url> <version> [wait-seconds] [interval-seconds]
//
// Exit 0 once the version is live, 1 when it is not after the wait, 2 on a
// wrong call.

const VERSION = /^\d+\.\d+\.\d+$/;
const READ_MS = 10_000;

/** What Pages answers now: { version }, or { problem } when it names none. */
async function read(url) {
  try {
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(READ_MS) });
    if (!response.ok) return { problem: `answers HTTP ${response.status}` };
    const { version } = await response.json();
    return VERSION.test(version) ? { version } : { problem: "names no version" };
  } catch (e) {
    return { problem: `cannot be read (${e.name})` };
  }
}

/** Reads until the version is live or the wait is over; the last answer. */
async function waitFor(url, version, waitMs, intervalMs) {
  const end = Date.now() + waitMs;
  for (;;) {
    const answer = await read(url);
    const left = end - Date.now();
    if (answer.version === version || left <= 0) return answer;
    // The last read comes when the wait ends, not an interval before.
    await new Promise((resolve) => setTimeout(resolve, Math.min(intervalMs, left)));
  }
}

async function main([page, version, wait = "300", interval = "10"]) {
  if (!URL.canParse(page) || !VERSION.test(version) || !(Number(wait) >= 0) || !(Number(interval) >= 0)) {
    process.stderr.write("usage: node tools/release/check-live.js <pages-url> <version> [wait-seconds] [interval-seconds]\n");
    return 2;
  }
  const url = new URL("download/latest.json", page).href;
  const answer = await waitFor(url, version, wait * 1000, interval * 1000);
  if (answer.version === version) {
    process.stdout.write(`${url} serves ${version}\n`);
    return 0;
  }
  const found = answer.version ? `serves ${answer.version}, not ${version}` : `${answer.problem}, not ${version}`;
  process.stdout.write(`::error::The deploy reported success, but after ${wait} s ${url} ${found}. Publish again: gh workflow run pages.yml --ref main\n`);
  return 1;
}

main(process.argv.slice(2)).then((code) => (process.exitCode = code));
