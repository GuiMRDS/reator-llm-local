// CI only: the answer of a job that runs on a GitHub Mac, for the check that carries its name
// ("Tests (macOS)", "Packages (macOS)"). GitHub often has no Mac to give and cancels the job after
// 15 minutes without running a step: that one case is skipped, with a warning. Anything else that
// isn't a success fails, also when this can't tell what happened.
//
//   node scripts/mac-result.mjs "<job name>"   (GITHUB_TOKEN with actions: read and checks: read)
import console from "node:console";
import { appendFileSync } from "node:fs";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

const NO_MACHINE = "The job was not acquired by Runner";
const name = process.argv[2];
const { GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_TOKEN } = process.env;

async function get(path) {
  const res = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}/${path}`, {
    headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

async function verdict() {
  const { jobs } = await get(
    `actions/runs/${GITHUB_RUN_ID}/attempts/${GITHUB_RUN_ATTEMPT}/jobs?per_page=100`,
  );
  const job = jobs.find((j) => j.name === name);
  if (!job) throw new Error(`no job "${name}" in this run`);
  if (job.conclusion === "success") return { ok: true, text: `${name}: passed on a Mac.` };
  if (job.conclusion === "cancelled" && job.steps.length === 0) {
    const notes = await get(`check-runs/${job.id}/annotations`);
    if (notes.some((n) => n.message.startsWith(NO_MACHINE)))
      return { ok: true, skipped: true, text: `${name}: SKIPPED, GitHub had no Mac to run it.` };
  }
  return { ok: false, text: `${name}: ${job.conclusion ?? job.status}. See that job's log.` };
}

let result;
// GitHub may take a moment to write how a job ended.
for (let i = 0; i < 4; i++) {
  if (i) await sleep(5000);
  result = await verdict().catch((e) => ({ ok: false, text: `${name}: ${e.message}` }));
  if (result.ok) break;
}
console.log(`${result.ok ? (result.skipped ? "::warning::" : "") : "::error::"}${result.text}`);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${result.text}\n`);
process.exit(result.ok ? 0 : 1);
