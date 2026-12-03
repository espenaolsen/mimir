import { execFile } from 'node:child_process';

/**
 * Runs a CLI without a shell (arguments are never interpreted by a shell).
 * gh.exe and acli.exe are real executables on Windows, so no shell is needed.
 */
export function run(cmd: string, args: string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const detail = (stderr || err.message).toString().trim();
        reject(new Error(`${cmd} ${args.join(' ')} failed: ${detail}`));
        return;
      }
      resolve(stdout.toString());
    });
  });
}
