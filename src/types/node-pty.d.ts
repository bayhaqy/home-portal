declare module 'node-pty' {
  export interface IPty {
    pid: number;
    cols: number;
    rows: number;
    onData(cb: (data: string) => void): void;
    onExit(cb: (e: { exitCode: number; signal?: number }) => void): void;
    write(data: string): void;
    resize(cols: number, rows: number): void;
    kill(signal?: string): void;
  }

  export interface IPtyForkOptions {
    name?: string;
    cols?: number;
    rows?: number;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    encoding?: string;
  }

  export function spawn(file: string, args: string[], options: IPtyForkOptions): IPty;
}
