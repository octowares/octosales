---
trigger: always_on
description: Mandatory local testing & resource limits to prevent OOM crashes on this 15 GiB RAM machine
---

# Local Testing Resource Limits (MANDATORY)

On this machine (16 CPU cores / 15 GiB RAM), running Vitest across many files (even with `--maxWorkers=2`) causes Vite's transform/module cache and worker memory to grow until RAM hits 100% and the PC freezes.

**You MUST follow these rules whenever running tests or checks locally:**

1. **NEVER run broad or full-suite commands locally:**
   - Do **NOT** run `pnpm test:unit`, `pnpm cercas`, `pnpm gov:verify`, or directory-wide `vitest run` commands — **not even with `--maxWorkers=2`**.
2. **ONLY run targeted single-file (or 1–3 explicit files) tests locally with 1 worker:**
   ```bash
   pnpm vitest run path/to/file.test.ts --maxWorkers=1
   pnpm vitest run path/to/file.test.ts -t "test name" --maxWorkers=1
   ```
3. **NEVER run full-repo `pnpm typecheck` locally** (`tsconfig.typecheck.json` exceeds 6 GiB heap across all test files).
4. **Rely on GitHub Actions CI** for `cercas`, full `test:unit`, `typecheck`, `invariants`, and `e2e`.
