// The plugin type-check has no @types/node. These are the Node APIs the worker uses.
declare const process: {
  platform: string
  arch: string
  cwd(): string
  env: Record<string, string | undefined>
}

declare module 'node:child_process' {
  export type ExecFileError = Error & {
    code?: string | number
    stdout?: string
    stderr?: string
    killed?: boolean
  }
  export function execFile(
    file: string,
    args: readonly string[],
    options: {
      env?: Record<string, string | undefined>
      signal?: AbortSignal
      timeout?: number
      windowsHide?: boolean
      encoding?: 'utf8'
    },
    callback: (error: ExecFileError | null, stdout: string, stderr: string) => void
  ): void
}

declare module 'node:crypto' {
  export interface Hash {
    update(data: Uint8Array | string): Hash
    digest(encoding: 'hex'): string
  }
  export function createHash(algorithm: string): Hash
  export function randomBytes(size: number): { toString(encoding: 'hex'): string }
}

declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function mkdtempSync(prefix: string): string
}

declare module 'node:fs/promises' {
  export function readFile(path: string): Promise<Uint8Array>
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function writeFile(
    path: string,
    data: string | Uint8Array,
    options?: { mode?: number }
  ): Promise<void>
  export function mkdir(path: string, options?: { recursive?: boolean; mode?: number }): Promise<unknown>
  export function readdir(path: string): Promise<string[]>
  export function rename(from: string, to: string): Promise<void>
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
  export function chmod(path: string, mode: number): Promise<void>
  export function stat(path: string): Promise<{ mode: number; isDirectory(): boolean }>
}

declare module 'node:os' {
  export function homedir(): string
  export function userInfo(): { homedir: string }
  export function tmpdir(): string
}

declare module 'node:path' {
  export function join(...parts: string[]): string
  export function dirname(path: string): string
  export function basename(path: string): string
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string
  export function pathToFileURL(path: string): URL
}
