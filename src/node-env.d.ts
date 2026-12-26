// Minimal strict TypeScript declarations for Node.js built-ins used by the trusted worker.
// Keeps the plugin folder zero-dependency (no node_modules needed for strict tsc --noEmit).

declare namespace NodeJS {
  interface Process {
    readonly platform: string
    readonly pid: number
    readonly ppid: number
    readonly argv: string[]
    readonly execPath: string
    readonly env: Record<string, string | undefined>
  }
}

declare var process: NodeJS.Process

interface Buffer extends Uint8Array {
  readonly byteLength: number
  toString(encoding?: string): string
}

declare var Buffer: {
  from(input: string, encoding?: string): Buffer
  from(input: Uint8Array): Buffer
  isBuffer(obj: unknown): obj is Buffer
  concat(list: readonly Buffer[]): Buffer
  byteLength(string: string, encoding?: string): number
}

declare module 'node:crypto' {
  export function randomBytes(size: number): Buffer
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean
}

declare module 'node:fs' {
  export const constants: { readonly X_OK: number }
}

declare module 'node:fs/promises' {
  export interface StatResult {
    readonly mode: number
    isFile(): boolean
  }
  export function access(path: string, mode?: number): Promise<void>
  export function chmod(path: string, mode: number): Promise<void>
  export function mkdir(path: string, options?: { recursive?: boolean; mode?: number }): Promise<string | undefined>
  export function mkdtemp(prefix: string): Promise<string>
  export function readdir(path: string): Promise<string[]>
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function rename(oldPath: string, newPath: string): Promise<void>
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
  export function stat(path: string): Promise<StatResult>
  export function unlink(path: string): Promise<void>
  export function writeFile(path: string, data: string, options?: { encoding?: 'utf8'; mode?: number }): Promise<void>
}

declare module 'node:os' {
  export function homedir(): string
  export function tmpdir(): string
}

declare module 'node:path' {
  export function dirname(p: string): string
  export function join(...paths: string[]): string
  export const posix: {
    isAbsolute(p: string): boolean
    join(...paths: string[]): string
  }
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string
}

declare module 'node:util' {
  export function promisify<TArgs extends unknown[], TResult>(
    fn: (...args: [...TArgs, (err: Error | null, res: TResult) => void]) => void
  ): (...args: TArgs) => Promise<TResult>
}

declare module 'node:child_process' {
  export interface ExecFileOptions {
    timeout?: number
    maxBuffer?: number
    env?: Record<string, string | undefined>
  }
  export function execFile(
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: (error: Error | null, result: { stdout: string; stderr: string }) => void
  ): void
}

declare module 'node:http' {
  export interface IncomingMessage extends AsyncIterable<Buffer | Uint8Array> {
    readonly method?: string
    readonly url?: string
    readonly headers: Record<string, string | string[] | undefined>
    readonly socket: { readonly remoteAddress?: string }
    on(event: string, listener: (...args: unknown[]) => void): this
  }
  export interface ServerResponse {
    readonly destroyed: boolean
    readonly writableEnded: boolean
    writeHead(statusCode: number, headers?: Record<string, string | number>): this
    write(chunk: string): boolean
    end(chunk?: string): this
    destroy(): this
    on(event: string, listener: (...args: unknown[]) => void): this
  }
  export interface Server {
    once(event: string, listener: (...args: unknown[]) => void): this
    off(event: string, listener: (...args: unknown[]) => void): this
    listen(port: number, host: string, callback: () => void): this
    address(): { port: number } | string | null
    close(callback: () => void): this
    unref?: () => void
  }
  export function createServer(
    listener: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  ): Server
}
