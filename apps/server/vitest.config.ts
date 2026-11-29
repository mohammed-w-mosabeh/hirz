import { defineProject } from 'vitest/config';
// Argon2id and full setup flows per test: allow headroom on busy CI runners.
export default defineProject({ test: { name: 'server', environment: 'node', testTimeout: 15_000 } });
