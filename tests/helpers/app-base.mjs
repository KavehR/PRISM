/**
 * Checkout-aware base path for all test URLs.
 *
 * XAMPP serves each working tree at http://localhost/<folder>/ — deriving
 * the prefix from this repo's folder name means every checkout (main
 * `prism`, worktrees like `prism-fable-eval`) tests ITSELF, never a
 * sibling checkout. In CI, http-server serves the repo root directly,
 * so the prefix is empty.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const APP_BASE = process.env.CI ? '' : `/${path.basename(repoRoot)}`;
