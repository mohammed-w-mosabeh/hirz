/** Side effects the commands need, injectable for tests. */
export interface Deps {
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Ask the user; `hidden` mutes echo (passphrases, enrolment codes). */
  prompt: (question: string, hidden: boolean) => Promise<string>;
  isTTY: boolean;
}
