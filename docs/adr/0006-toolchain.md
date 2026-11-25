# 0006 — Toolchain: TypeScript 6.0, native type stripping for the server

- **Status:** accepted
- **Date:** 2026-11-25

## Context

TypeScript 7 (native) is current, but `typescript-eslint` 8.x supports `typescript <6.1`. Node 22.18+
strips TypeScript types natively.

## Decision

- Pin TypeScript 6.0.x until typescript-eslint supports 7.
- All TS uses erasable syntax only (`erasableSyntaxOnly`, `verbatimModuleSyntax`, `.ts` import
  extensions). Workspace packages export their `src/*.ts` directly; the server runs with
  `node apps/server/src/main.ts` — no bundler/transpiler for server or packages. `tsc --noEmit` is the
  typecheck. Only the web app is built (Vite).

## Consequences

Fewer build steps and dependencies (good for the supply-chain goal in PLAN §5.3). No enums or
parameter properties in server/package code.
