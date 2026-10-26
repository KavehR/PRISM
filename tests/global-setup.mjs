// Test runs yield the CPU to other work on this machine (not on CI). The
// runner drops to BelowNormal before it starts its workers, which hand it on
// to their browsers. Chrome raises its own GPU process to AboveNormal, and
// headless WebGL draws there (on the CPU where SwiftShader draws it): every
// 5 s any chrome-headless-shell process above BelowNormal is moved down.
import { execFile } from 'node:child_process';
import { constants, getPriority, setPriority } from 'node:os';

const BELOW_NORMAL = constants.priority.PRIORITY_BELOW_NORMAL;
const CHROME_LIST = ['/fi', 'imagename eq chrome-headless-shell.exe', '/fo', 'csv', '/nh'];

let listing = false;

function lowerChrome() {
    if (listing) return;
    listing = true;
    execFile('tasklist', CHROME_LIST, { windowsHide: true, timeout: 10000 }, (error, stdout) => {
        listing = false;
        if (error) return;
        for (const [, pid] of stdout.matchAll(/^"chrome-headless-shell\.exe","(\d+)"/gm)) {
            try {
                // Node's scale: lower numbers are higher priorities
                if (getPriority(Number(pid)) < BELOW_NORMAL) setPriority(Number(pid), BELOW_NORMAL);
            } catch {
                // the process ended in between
            }
        }
    });
}

export default function globalSetup() {
    if (process.env.CI) return;
    setPriority(BELOW_NORMAL);
    if (process.platform !== 'win32') return;
    const timer = setInterval(lowerChrome, 5000);
    timer.unref();
    return () => clearInterval(timer);
}
