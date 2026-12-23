/** A shell's word (OSC 133) that a command starts, or has ended with an exit code; aid tells apart a shell run inside another. */
export type ShellMark = { started: number; aid?: string } | { ended: number; aid?: string; code?: number };

const ESC = 0x1b, BEL = 0x07;
const PREFIX = [ESC, 0x5d, 0x31, 0x33, 0x33, 0x3b]; // ESC ] 1 3 3 ;
/** A longer one isn't waited for (fish puts the command line in it). */
const MAX = 16_384;
const latin1 = new TextDecoder("latin1");

/** Finds the marks in a session's output, also ones cut in two by its chunks. */
export class MarkScanner {
  private rest?: Uint8Array;

  scan(data: Uint8Array, now = Date.now()): ShellMark[] {
    if (this.rest) {
      const joined = new Uint8Array(this.rest.length + data.length);
      joined.set(this.rest);
      joined.set(data, this.rest.length);
      data = joined;
      this.rest = undefined;
    }
    const found: ShellMark[] = [];
    for (let at = data.indexOf(ESC); at >= 0; at = data.indexOf(ESC, at + 1)) {
      let n = 1;
      while (n < PREFIX.length && data[at + n] === PREFIX[n]) n++;
      if (n < PREFIX.length && at + n < data.length) continue; // another sequence
      let end = at + n;
      while (end < data.length && data[end] !== BEL && data[end] !== ESC) end++;
      if (end >= data.length) {
        if (end - at < MAX) this.rest = data.slice(at);
        break;
      }
      const [kind, ...args] = latin1.decode(data.subarray(at + n, end)).split(";");
      const aid = args.find((a) => a.startsWith("aid="))?.slice(4);
      if (kind === "C") found.push({ started: now, ...(aid ? { aid } : {}) });
      if (kind === "D") found.push({ ended: now, ...(aid ? { aid } : {}), ...(/^\d{1,10}$/.test(args[0] ?? "") ? { code: Number(args[0]) } : {}) });
    }
    return found;
  }
}
