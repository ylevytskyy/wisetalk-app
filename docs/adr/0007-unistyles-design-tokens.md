# 0007 — Design system on Unistyles 3 and typed tokens

The design system is `libs/ui/{tokens,theme,primitives,components}`, styled with Unistyles 3 (theme changes without React re-renders, typed variants) and reviewed in Storybook (web, plus a Storybook RN entry that is built but not run on a device, because the owner chose web snapshots). Components may only consume Design Tokens, enforced by lint. We chose Unistyles over NativeWind, despite existing NativeWind tooling in this workspace, because the design system needs typed tokens and variants. Tamagui was rejected for lock-in.

Status: accepted (2026-10-02)
