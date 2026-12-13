/**
 * Exit code to report for a finished child process. A child ended by a
 * signal (killed, out of memory, timed out) reports a `null` code: that
 * is a failure, never the success `code ?? 0` would make of it.
 *
 * @param {number | null} code
 * @returns {number}
 */
export function childExitCode(code) {
    return code ?? 1;
}
