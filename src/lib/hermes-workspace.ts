// Typed access to the Hermes Workspace module (server/hermes-workspace.js).
// Singleton in the server.js process (globalThis.__hermesWorkspace); lazily booted from here when
// the portal is run without server.js (tooling).
import path from 'node:path';
import { createRequire } from 'node:module';

export interface WorkspaceApiResult {
  status: number;
  body: unknown;
  audit?: { action: string; detail: string };
}

export interface HermesWorkspaceApi {
  isMain(id: string): boolean;
  isHidden(id: string): boolean;
}

type G = typeof globalThis & { __hermesWorkspace?: HermesWorkspaceApi };

function load(file: string): unknown {
  const root = process.cwd();
  const req = createRequire(path.join(root, 'package.json'));
  return req(path.join(root, 'server', file));
}

export function hermesWorkspace(): HermesWorkspaceApi {
  const g = globalThis as G;
  if (g.__hermesWorkspace) return g.__hermesWorkspace;
  return (load('hermes-workspace.js') as { boot(): HermesWorkspaceApi }).boot();
}

export async function workspaceApi(input: {
  method: string;
  segments: string[];
  query: Record<string, string>;
  body: unknown;
}): Promise<WorkspaceApiResult> {
  const ws = hermesWorkspace();
  const api = load('hermes-workspace-api.js') as { handle(ws: unknown, i: typeof input): Promise<WorkspaceApiResult> };
  return api.handle(ws, input);
}
