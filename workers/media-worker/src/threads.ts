// A few threads that each answer one question at a time.
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";

/** Leaves the computer some room for everything else. */
export const THREADS = Math.min(4, Math.max(1, availableParallelism() - 2));

export function createThreads<Question, Answer>(file: URL, count = THREADS) {
  const threads = Array.from({ length: count }, () => new Worker(file));
  // A thread that fails ends, and would never answer.
  const broken = new Promise<never>((_, reject) => {
    for (const thread of threads) thread.on("error", reject);
  });
  broken.catch(() => {});
  const free = [...threads];
  const waiting: ((thread: Worker) => void)[] = [];
  const release = (thread: Worker) => {
    const next = waiting.shift();
    if (next) next(thread);
    else free.push(thread);
  };
  return {
    /** Resolves once a thread has begun, with a promise of the answer. */
    async ask(question: Question): Promise<{ answer: Promise<Answer> }> {
      const thread = free.pop() ?? (await Promise.race([new Promise<Worker>((resolve) => waiting.push(resolve)), broken]));
      const answer = new Promise<Answer>((resolve) => {
        thread.once("message", (found: Answer) => {
          release(thread);
          resolve(found);
        });
        thread.postMessage(question);
      });
      return { answer: Promise.race([answer, broken]) };
    },
    close: () => Promise.all(threads.map((thread) => thread.terminate())),
  };
}
