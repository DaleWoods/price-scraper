import net, { type AddressInfo } from 'node:net';

/**
 * Stands where the database is said to be and passes everything on to the real
 * one, until a test closes it: then the database is gone, for the app and for
 * nobody else.
 *
 * Call `standBefore` before importing anything that asks the database.
 */
export class DatabaseDoor {
  private port = 0;
  private server: net.Server | null = null;
  private quiet = false;
  private question: string | null = null;
  private readonly connections = new Set<net.Socket>();
  private readonly real: URL;

  private constructor(databaseUrl: string) {
    this.real = new URL(databaseUrl);
  }

  /** Point the app at a door in front of its database, open or not. */
  static async standBefore({ open }: { open: boolean }): Promise<DatabaseDoor> {
    const door = new DatabaseDoor(process.env.DATABASE_URL!);
    await door.open();
    const address = new URL(process.env.DATABASE_URL!);
    address.hostname = '127.0.0.1';
    address.port = String(door.port);
    process.env.DATABASE_URL = address.toString();
    if (!open) await door.close();
    return door;
  }

  /** What must never be shown to anybody. */
  get secrets(): RegExp {
    return new RegExp(`${this.port}|127\\.0\\.0\\.1|${this.real.username}`);
  }

  get isOpen(): boolean {
    return this.server !== null;
  }

  open = async (): Promise<void> => {
    if (this.server) return;
    this.quiet = false;
    const server = net.createServer((inside) => {
      inside.on('data', (asked) => {
        if (this.question && asked.includes(this.question)) void this.close();
      });
      if (this.quiet) {
        this.connections.add(inside);
        inside.on('error', () => undefined);
        return;
      }
      const outside = net.connect(Number(this.real.port || 5432), this.real.hostname);
      for (const [one, other] of [[inside, outside], [outside, inside]] as const) {
        this.connections.add(one);
        one.on('error', () => other.destroy());
        one.on('close', () => {
          this.connections.delete(one);
          other.destroy();
        });
        one.pipe(other);
      }
    });
    this.server = server;
    await new Promise<void>((resolve) => server.listen(this.port, '127.0.0.1', resolve));
    this.port = (server.address() as AddressInfo).port;
  };

  /** Stop answering without hanging up, as a lost network does. Close and open it to end that. */
  goQuiet(): void {
    this.quiet = true;
    for (const socket of this.connections) {
      socket.unpipe();
      socket.pause();
    }
  }

  /** Close as soon as something containing this is asked: part-way through whatever asks it. */
  closeWhenAsked(question: string): void {
    this.question = question;
  }

  close = async (): Promise<void> => {
    const server = this.server;
    this.server = null;
    this.question = null;
    for (const socket of this.connections) socket.destroy();
    if (server) await new Promise((resolve) => server.close(resolve));
  };
}

/** Do something that is meant to be complained about in the log, and return what was said. */
export async function quietly(work: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const kept = { error: console.error, warn: console.warn };
  const keep = (...parts: unknown[]) => void lines.push(parts.map(String).join(' '));
  console.error = keep;
  console.warn = keep;
  try {
    await work();
  } finally {
    Object.assign(console, kept);
  }
  return lines;
}
