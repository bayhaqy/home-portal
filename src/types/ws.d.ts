declare module 'ws' {
  import { EventEmitter } from 'node:events';
  import { Server as HttpServer } from 'node:http';
  import { Socket } from 'node:net';

  export class WebSocket extends EventEmitter {
    static readonly CONNECTING: number;
    static readonly OPEN: number;
    static readonly CLOSING: number;
    static readonly CLOSED: number;
    readonly readyState: number;
    constructor(address: string, options?: Record<string, unknown>);
    send(data: string | Buffer): void;
    close(code?: number, reason?: string): void;
    on(event: 'message', cb: (data: Buffer) => void): this;
    on(event: 'close', cb: () => void): this;
    on(event: 'error', cb: (err: Error) => void): this;
    on(event: string, cb: (...args: unknown[]) => void): this;
  }

  export interface ServerOptions {
    noServer?: boolean;
    server?: HttpServer;
    port?: number;
  }

  export class WebSocketServer extends EventEmitter {
    constructor(options?: ServerOptions);
    handleUpgrade(req: unknown, socket: Socket, head: Buffer, cb: (ws: WebSocket) => void): void;
    on(event: 'connection', cb: (ws: WebSocket) => void): this;
    close(cb?: () => void): void;
  }
}
