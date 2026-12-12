import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { newMateContext } from '../../../lib/newmate-context.js';

/**
 * `newmate_shell` — NewMate's OWN shell, and only ever a FALLBACK.
 *
 * The rule this tool exists under, in the user's words (2026-12-10):「补一个 newMate 专用
 * newmate_shell … 但注意专用 newmate_shell 强调作为原生 dsh 的 shell 工具不可用时的退路」.
 * So the tool is not a second way to run commands; it is what a NewMate turn has left when the
 * host's own shell tool is not in the run's tool set at all. Two structural consequences, and
 * both are enforced rather than promised:
 *
 *   1. THE CATALOG DECIDES. `newMateRunTools` only offers this name when the run's reach carries
 *      no host shell tool (`pwsh`, `bash`, `shell` — whatever the platform registers). A host
 *      that gives NewMate its own shell never sees `newmate_shell`. `verify-newmate-shell`
 *      pins both halves.
 *   2. THE CALL DECIDES AGAIN. The run context records whether a host shell was offered, and
 *      `execute` refuses when one was: a stale tool definition (a config change, a run resumed
 *      across an upgrade) can never quietly downgrade a sandboxed, policy-checked shell into
 *      this direct one.
 *
 * WHAT THIS TOOL IS NOT. It spawns a process straight from the DSH host process: no
 * `tools/pre-execute` policy, no approval, no file sandbox. That is the price of being the
 * fallback, and it is why it is fenced the way above, bounded below, and why it is never
 * offered to an autonomous check-in. When the host shell IS available, its own tool is the
 * right one precisely because it carries those gates.
 *
 * THE LADDER, per platform, tried in order and remembered per call:
 *
 *   Windows    pwsh.exe (PowerShell 7) → powershell.exe (Windows PowerShell 5.1) → cmd.exe
 *   Unix-like  bash → sh
 *
 * pwsh 7 first is the user's requirement; Windows PowerShell 5.1 next is what a machine
 * without 7 actually has (measured on this desktop: `WindowsApps\pwsh.exe` is an execution
 * alias that can answer ENOENT, which is why the ladder advances on a spawn failure instead of
 * assuming the first name that resolves on PATH will run).
 */

export const NEWMATE_SHELL_TOOL = 'newmate_shell';
/** The host shell tool names: the presence of any one of them suppresses this fallback. */
export const HOST_SHELL_TOOLS = Object.freeze(['pwsh', 'bash', 'shell']);
export const SHELL_TIMEOUT_DEFAULT_MS = 60000;
export const SHELL_TIMEOUT_MAX_MS = 300000;
export const SHELL_MAX_COMMAND_CHARS = 8000;
/** Per stream, so one chatty command cannot flood a model turn with megabytes. */
export const SHELL_MAX_STREAM_CHARS = 12000;

const WINDOWS_COMMAND_ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];

/**
 * The ladder for one platform, in the order it is tried.
 *
 * `NEWMATE_SHELL` is an escape hatch for a machine whose shell is somewhere unusual; it is
 * tried FIRST and does not remove the ladder's own entries, so a wrong override still degrades
 * into a working shell rather than into no shell at all.
 */
export function shellChain({ platform = process.platform, env = process.env } = {}) {
  const chain = [];
  const override = typeof env?.NEWMATE_SHELL === 'string' ? env.NEWMATE_SHELL.trim() : '';
  if (override) chain.push({ id: 'override', label: 'NEWMATE_SHELL', file: override, args: platform === 'win32' ? WINDOWS_COMMAND_ARGS : ['-lc'] });
  if (platform === 'win32') {
    chain.push({ id: 'pwsh', label: 'PowerShell 7', file: 'pwsh.exe', args: WINDOWS_COMMAND_ARGS });
    chain.push({ id: 'powershell', label: 'Windows PowerShell 5.1', file: 'powershell.exe', args: WINDOWS_COMMAND_ARGS });
    const comspec = typeof env?.ComSpec === 'string' && env.ComSpec.trim() ? env.ComSpec.trim() : 'cmd.exe';
    chain.push({ id: 'cmd', label: 'cmd.exe', file: comspec, args: ['/d', '/s', '/c'] });
  } else {
    chain.push({ id: 'bash', label: 'bash', file: 'bash', args: ['-lc'] });
    chain.push({ id: 'sh', label: 'sh', file: 'sh', args: ['-c'] });
  }
  return chain;
}

const clip = (value) => value.length > SHELL_MAX_STREAM_CHARS
  ? { text: value.slice(0, SHELL_MAX_STREAM_CHARS), truncated: true }
  : { text: value, truncated: false };

/** One attempt with one candidate. Resolves; never rejects. */
function runCandidate(candidate, command, { cwd, timeoutMs, signal }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(candidate.file, [...candidate.args, command], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ spawnError: error });
      return;
    }
    const startedAt = Date.now();
    let stdout = '', stderr = '', settled = false, timedOut = false, aborted = false;
    const settle = (patch) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (typeof signal?.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
      resolve({ stdout: clip(stdout), stderr: clip(stderr), durationMs: Date.now() - startedAt, timedOut, aborted, ...patch });
    };
    const stop = (reason) => {
      if (reason === 'abort') aborted = true;
      else timedOut = true;
      try { child.kill(); } catch { /* already gone */ }
    };
    const onAbort = () => stop('abort');
    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    timer.unref?.();
    if (signal) {
      if (signal.aborted) { stop('abort'); }
      else signal.addEventListener?.('abort', onAbort, { once: true });
    }
    child.stdout?.on('data', (chunk) => { if (stdout.length < SHELL_MAX_STREAM_CHARS * 2) stdout += String(chunk); });
    child.stderr?.on('data', (chunk) => { if (stderr.length < SHELL_MAX_STREAM_CHARS * 2) stderr += String(chunk); });
    child.once('error', (error) => settle({ spawnError: error }));
    child.once('close', (exitCode, exitSignal) => settle({ exitCode: exitCode ?? null, exitSignal: exitSignal ?? null }));
  });
}

/**
 * Run one command through the ladder.
 *
 * A candidate that cannot be spawned at all (ENOENT/EACCES — the alias case) advances the
 * ladder; a candidate that spawns and then fails keeps its own exit status, because that is a
 * result the model has to read, not a reason to try a different shell.
 */
export async function runShell(command, { cwd, timeoutMs = SHELL_TIMEOUT_DEFAULT_MS, signal, platform = process.platform, env = process.env } = {}) {
  const chain = shellChain({ platform, env });
  const tried = [];
  let lastSpawnError;
  for (const candidate of chain) {
    tried.push(candidate.id);
    const result = await runCandidate(candidate, command, { cwd, timeoutMs, signal });
    if (!result.spawnError) {
      return { ok: true, shell: candidate.id, shellLabel: candidate.label, shellPath: candidate.file, tried, ...result };
    }
    lastSpawnError = result.spawnError;
    if (result.spawnError?.code !== 'ENOENT' && result.spawnError?.code !== 'EACCES') break;
  }
  return { ok: false, code: 'shell_not_found', tried, error: lastSpawnError ? String(lastSpawnError.message ?? lastSpawnError) : 'no shell candidate could be started', ...(lastSpawnError?.code ? { errno: lastSpawnError.code } : {}) };
}

const text = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * The tool. `base` is the directory relative `workdir`s resolve against and the default cwd; it
 * is NewMate's own workspace, created on first use.
 */
export function shellDefinition({ base = () => process.cwd() } = {}) {
  const resolveBase = () => {
    try {
      const value = base();
      if (typeof value === 'string' && value.trim()) {
        const absolute = path.resolve(value.trim());
        fs.mkdirSync(absolute, { recursive: true });
        return absolute;
      }
    } catch { /* fall through to the process directory */ }
    return process.cwd();
  };
  return {
    name: NEWMATE_SHELL_TOOL,
    description: '在用户这一轮里运行一条本机命令（退路工具）：只有当宿主没有提供自己的 shell 工具（pwsh/bash）时才会出现在工具目录里。按平台顺序选择解释器：Windows 依次 PowerShell 7（pwsh）→ Windows PowerShell 5.1 → cmd.exe；macOS/Linux 依次 bash → sh；实际用了哪个写回执的 shell 字段。它直接在本机进程里执行，不经过宿主 shell 工具的沙箱、审批与文件策略——宿主有 shell 工具时用宿主的那个，不要用这个。每次调用独立进程，超时默认 ' + (SHELL_TIMEOUT_DEFAULT_MS / 1000) + ' 秒（上限 ' + (SHELL_TIMEOUT_MAX_MS / 1000) + ' 秒），stdout/stderr 各截到 ' + SHELL_MAX_STREAM_CHARS + ' 字符并标 truncated。删除、移动、覆盖前先核对解析后的绝对路径；只做用户交代过的那件事。',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1, maxLength: SHELL_MAX_COMMAND_CHARS, description: '要执行的命令正文，按所选解释器的语法书写（PowerShell 或 POSIX sh）。' },
        description: { type: 'string', minLength: 1, maxLength: 200, description: '一句说明这条命令做什么，会进日志，不要写进命令正文里。' },
        workdir: { type: 'string', maxLength: 1024, description: '工作目录：绝对路径，或相对于 NewMate 工作区的相对路径。不给就用 NewMate 工作区。' },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: SHELL_TIMEOUT_MAX_MS, description: '超时毫秒，默认 ' + SHELL_TIMEOUT_DEFAULT_MS + '，上限 ' + SHELL_TIMEOUT_MAX_MS + '。' },
      },
      required: ['command', 'description'],
      additionalProperties: false,
    },
    async execute(args = {}, execution = {}) {
      const command = text(args.command);
      if (!command) return { ok: false, code: 'shell_invalid_command', error: 'command 不能为空' };
      if (command.length > SHELL_MAX_COMMAND_CHARS) return { ok: false, code: 'shell_command_too_long', error: '命令超过 ' + SHELL_MAX_COMMAND_CHARS + ' 字符' };
      const context = newMateContext();
      if (!context) return { ok: false, code: 'shell_outside_newmate', error: '这是 NewMate 自己的退路 shell，只能在 NewMate 的回合里调用' };
      if (context.hostShell) return { ok: false, code: 'host_shell_available', error: '本轮已有宿主的 shell 工具（' + context.hostShell + '）；用宿主那个，它带沙箱与审批' };
      const root = resolveBase();
      const requested = text(args.workdir);
      const cwd = requested ? path.resolve(root, requested) : root;
      let stats;
      try { stats = fs.statSync(cwd); } catch { return { ok: false, code: 'shell_workdir_missing', error: '工作目录不存在：' + cwd }; }
      if (!stats.isDirectory()) return { ok: false, code: 'shell_workdir_not_directory', error: '工作目录不是目录：' + cwd };
      const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || SHELL_TIMEOUT_DEFAULT_MS, 1000), SHELL_TIMEOUT_MAX_MS);
      const result = await runShell(command, { cwd, timeoutMs, signal: execution?.signal });
      if (!result.ok) return result;
      if (result.aborted) return { ok: false, code: 'shell_aborted', error: '这一轮被取消，命令已终止', shell: result.shell, tried: result.tried };
      return {
        ok: true,
        shell: result.shell,
        shell_label: result.shellLabel,
        shell_path: result.shellPath,
        tried: result.tried,
        cwd,
        exitCode: result.exitCode,
        exitSignal: result.exitSignal ?? null,
        timedOut: result.timedOut,
        durationMs: result.durationMs,
        stdout: result.stdout.text,
        stdoutTruncated: result.stdout.truncated,
        stderr: result.stderr.text,
        stderrTruncated: result.stderr.truncated,
      };
    },
  };
}