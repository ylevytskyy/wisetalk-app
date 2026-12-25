# 0005 — Nx + pnpm monorepo

Everything (Expo app, NestJS services, design system, contracts) lives in one Nx + pnpm workspace. `@nx/enforce-module-boundaries` tags (`type:*`, `scope:*`) are the guard against cross-service imports, and `nx affected` keeps CI proportional to the change. We picked Nx over Turborepo because Turborepo has no first-party Nest/Expo generators or boundary enforcement.

Status: accepted (2026-10-02)
