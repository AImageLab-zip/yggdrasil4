/** What the commands print and ask. Messages go to stderr; `ygg projects` prints its list to stdout. */
import { createInterface, type Interface } from "node:readline";

export interface Output {
  info(message: string): void;
  /** Verbose details, shown with `--verbose`. */
  debug?(message: string): void;
  /** Asks for one line of input. */
  prompt(question: string): Promise<string>;
}

/**
 * The terminal: lines on stderr, answers read from stdin one line at a time (a test may pipe
 * them in). Reading starts on the first prompt.
 */
export class Terminal implements Output {
  private reader: Interface | undefined;
  private readonly lines: string[] = [];
  private readonly waiting: ((line: string | undefined) => void)[] = [];
  private closed = false;

  constructor(private readonly verbose = false) {}

  info(message: string): void {
    process.stderr.write(`${message}\n`);
  }

  debug(message: string): void {
    if (this.verbose) process.stderr.write(`${message}\n`);
  }

  prompt(question: string): Promise<string> {
    process.stderr.write(question);
    if (!this.reader) {
      this.reader = createInterface({ input: process.stdin, terminal: false });
      this.reader.on("line", (line) => {
        const waiter = this.waiting.shift();
        if (waiter) waiter(line);
        else this.lines.push(line);
      });
      this.reader.on("close", () => {
        this.closed = true;
        for (const waiter of this.waiting.splice(0)) waiter(undefined);
      });
    }
    const queued = this.lines.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (this.closed) return Promise.reject(new Error("no more input"));
    return new Promise((resolve, reject) =>
      this.waiting.push((line) =>
        line === undefined ? reject(new Error("no more input")) : resolve(line),
      ),
    );
  }

  /** Stops reading stdin, so the process can exit. */
  close(): void {
    this.reader?.close();
  }
}
