// Runs one job in the cloud container and ends. modal_app.py checked the
// signature and passes the signed body on through stdin.
import { text } from "node:stream/consumers";
import { parseCloudEnv } from "./env.mjs";
import { createHandlers, parseJob, refuseJob, runJob } from "./run.mjs";

const env = parseCloudEnv(process.env);
const job = parseJob(Buffer.from(await text(process.stdin)));
const refused = job ? refuseJob(env, job) : [400, "invalid_job"];
if (!job || refused) {
  console.error(`refused: ${refused?.[1]}`);
  process.exitCode = 1;
} else {
  console.log(await runJob(env, job, createHandlers(env)[job.kind], new AbortController()));
}
