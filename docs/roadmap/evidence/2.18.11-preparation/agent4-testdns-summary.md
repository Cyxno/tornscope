# Test-only netguard variant (`netguard-testdns.so`) — READY

Author: Agent 4, 2026-12-24T22:54–22:57Z. No production access, no repo edits, strict guard untouched.

## What was added

| Artifact | Path | sha256 |
|---|---|---|
| Test-only guard | `/tmp/opencode/prep-2.18.11/isolated/netguard/netguard-testdns.so` | `9d925b3e172fe08c80bcbd44293f8b3c619e1ddf9b2a07d6f42b3e8a4f6bd04f` |
| Source | `/tmp/opencode/prep-2.18.11/isolated/netguard/netguard-testdns.c` | `aebd951cf96a005ffc95354060e341db1d23da5779ab64100f06ef963b0391a3` |
| Launcher | `/tmp/opencode/prep-2.18.11/isolated/bin/run-candidate-testdns` | `da03c438bbbfeca97fb6a96068ef90a9de110f78fdcc38ffc6c2fc90beb7cda1` |
| Probe | `/tmp/opencode/prep-2.18.11/isolated/netguard/testdns_probe` (+ `.c`) | `a0a57b0d…` / `4a417161…` |
| **Strict guard (unchanged)** | `/tmp/opencode/prep-2.18.11/isolated/netguard/netguard.so` | `98bcf882c308f73784e1a428228fd6f60d059a699e91f15812742e31fc2d5e11` |
| Strict launcher (unchanged) | `/tmp/opencode/prep-2.18.11/isolated/bin/run-candidate` | `a2cb7e5c25124e64b69b923860cd0c2f60b78d6542c801df224518cbd54fcd28` |

- Synthetic mapping: exact host `fcm.googleapis.com` → `142.250.185.78` (public Google unicast IPv4; Python `ipaddress`: global=True, private/reserved/multicast/loopback/link-local/unspecified=False). Case-insensitive + optional single trailing dot; no subdomains, no suffix matches. No runtime/env override.
- Implemented locally in `getaddrinfo`, `gethostbyname`, `gethostbyname2`: no real DNS query or socket I/O. Logs `SYNTH ...` / `TESTDNS ...` lines to `isolated/logs/netguard/netguard-testdns.log`.
- Everything else identical to strict guard: all connect/sendto/sendmsg to non-loopback denied EACCES (including the synthesized IP), loopback-only bind, wildcard binds denied, raw sockets denied, all other hostnames denied, exec/spawn re-injection points at `netguard-testdns.so` itself, `unsetenv/clearenv/putenv` of guard vars blocked.

## Launcher usage (exact, for Agent 2)

```
/tmp/opencode/prep-2.18.11/isolated/bin/run-candidate-testdns --test-only \
  --env-file /tmp/opencode/prep-2.18.11/agent2/app-validation/envfiles/tests.env \
  --cwd /tmp/opencode/prep-2.18.11/isolated/apps-2.18.11/test-workspace \
  -- pnpm test
```

- `--test-only` is mandatory.
- Command must match test-runner pattern (`vitest`, `testdns`, or standalone `test`/`tests`/`test:*` token). `node apps/api/dist/index.js`, `pnpm start`, plain `node -e` without a test token are refused with exit 64. (Verified allow: `pnpm test`, `pnpm exec vitest run …`, `vitest run`, `pnpm run test:unit`; refuse: `node apps/api/dist/index.js`, `pnpm start`, `node dist/index.js`.)
- Same uid 1500/gid 1500 drop and sanitized env as `run-candidate`; `LD_PRELOAD=netguard-testdns.so`, `NETGUARD_LOG=isolated/logs/netguard/netguard-testdns.log`, `TORNSCOPE_TESTDNS_ONLY=1`. Reserved env overrides rejected (exit 64).
- Every invocation is appended (command only, no env values) to `isolated/logs/netguard/netguard-testdns-launcher.log`.
- **Never use for app server validation**; keep `run-candidate` (strict) for production-like app processes.

## Verification (all logs in this directory)

- `testdns-probe.log`: C probe 35/35 PASS (`failures=0`) — getaddrinfo(Null/443/named/canonname), gethostbyname/gethostbyname2, IPv6/AI_NUMERICHOST/service edge cases, other hosts denied, connect/sendto to 142.250.185.78 EACCES, loopback allowed, bind/raw blocked, unsetenv blocked, system/execve(minimal envp)/clearenv+execvp children re-injected with testdns guard and EACCES on synthesized IP.
- `testdns-node-probe.log`: 16/16 PASS (`failures=0`), uid=1500 — `dns.lookup(fcm)` → `142.250.185.78` (default, family 4, all), google/api.torn/example/subdomains → ENOTFOUND, connect/fetch to fcm IP/name → EACCES, loopback CONNECT_OK, wildcard bind EACCES.
- `testdns-python-probe.log`: 12/12 PASS (`failures=0`) — getaddrinfo/gethostbyname synth; other hosts gaierror; connect to synthesized IP PermissionError; loopback OK.
- `testdns-env-i-child.log`: `env -i node …` child still runs with `LD_PRELOAD=netguard-testdns.so`, fcm resolves to 142.250.185.78, connect to it EACCES → PASS.
- `testdns-guardrails-and-strict-selftest.txt`: launcher guardrails (missing flag, non-test command, reserved override → rc 64) and strict `selftest.sh` rerun (`selftest-20261224T225535Z.log`, `failures=0`, strict hash `98bcf882…` unchanged, strict probes all pass).
- `testdns-launcher-agent2-check.txt`: regex allow/refuse table + dry run with Agent2's env-file/cwd (uid 1500, testdns loader).
- `netguard-testdns-snapshot-2256Z.log` / `netguard-testdns-launcher-snapshot-2256Z.log`: snapshot at 22:56Z. Includes our probe activity plus Agent2's first testdns invocation at 22:55:24Z (`pnpm exec vitest run apps/api/tests/notifications-security.test.ts apps/worker/tests/notifications-engine.test.ts`), which produced 5 `SYNTH getaddrinfo(fcm.googleapis.com)` lines and `DENY connect(142.250.185.78:443)` lines (synthetic DNS worked; mock send attempts stayed blocked). Agent2's run exited 1 with vitest `ERR_IPC_CHANNEL_CLOSED` after the test run; Agent2 to rerun/confirm.

## Isolation state

- Strict guard hash `98bcf882…` and strict launcher `a2cb7e5c…` unchanged; strict selftest passes with only synthetic selftest denials.
- `env.json` now documents `testdns_variant`; `agent4/TESTDNS_STATUS` = `READY`.

---

## v2 fix — READY-v2 (2026-12-24T23:00–23:04Z)

**v1 was READY but broken on natural Node exit.** Agent2 reproduced a Node 22.24.0 segfault (`rc=139`) after a successful `dns.lookup('fcm.googleapis.com')` callback when the process exited naturally, and Vitest fork workers died with `ERR_IPC_CHANNEL_CLOSED`. Root cause: v1 allocated `struct addrinfo` and `sockaddr_in` as two separate `calloc`s. musl 1.2.6's `freeaddrinfo()` expects its internal `struct aibuf` layout (`src/network/lookup.h`: ai at 0, union sa at 0x30, `volatile int lock[1]` at 0x4c, `short slot` at 0x50, `short ref` at 0x52, size 88, canonical name inline after the block). It read/wrote past v1's 48-byte block (`slot`/`ref`/`lock` out of bounds), corrupting the heap. v1 probes hid it by ending with `process.exit()`.

**v2 change (only `netguard-testdns.c`/`.so`; policy identical):**
- `synth_getaddrinfo` allocates ONE block: `calloc(1, sizeof(struct synth_aibuf) + canon_len + 1)` where `struct synth_aibuf` mirrors musl 1.2.6 `struct aibuf` exactly, with compile-time `_Static_assert`s on size 88 and offsets 0x30/0x4c/0x50/0x52. `slot=0`, `ref=1`, `ai_addr=&b->sa.sin`, `ai_canonname` points after the block when `AI_CANONNAME` is set. Native, unmodified `freeaddrinfo()` frees synthetic results correctly; no `freeaddrinfo` override is needed. Also honors `AI_NUMERICSERV`.
- Mapping/policy untouched: exact `fcm.googleapis.com` → `142.250.185.78`; all other hosts denied; connect/sendto to synthesized IP and all non-loopback `EACCES`; wildcard bind/raw socket denied; exec/spawn re-injection; no env bypass.

| Artifact | sha256 |
|---|---|
| **v2 `netguard-testdns.so`** | `3e775f13e11a8b95a66692245cd2f64b930205c4ea625da96e678763dee0de7a` |
| v2 `netguard-testdns.c` | `c144fb806567cb8e45694f4918a3223b0ceccaed2e56337ea037c5d6f93eb9b3` |
| `run-candidate-testdns` (unchanged) | `da03c438bbbfeca97fb6a96068ef90a9de110f78fdcc38ffc6c2fc90beb7cda1` |
| strict `netguard.so` (unchanged) | `98bcf882c308f73784e1a428228fd6f60d059a699e91f15812742e31fc2d5e11` |
| strict `run-candidate` (unchanged) | `a2cb7e5c25124e64b69b923860cd0c2f60b78d6542c801df224518cbd54fcd28` |
| v1 `.so` (buggy, superseded) | `9d925b3e172fe08c80bcbd44293f8b3c619e1ddf9b2a07d6f42b3e8a4f6bd04f` |

**v2 evidence files:** `testdns_v2_natural_exit.js`, `testdns-v2-natural-exit-results.txt`, `loop_probe.c`/`loop_probe_2k.c`, `v2-testdns-probe.log`, `v2-testdns-python-probe.log`, `v2-testdns-node-probe.log`, `v2-guardrails.txt`, `v2-vitest-notifications-security.stdout.log`, `v2-vitest-notifications-combined.stdout.log`, `AGENT2-V2-NOTES.md`, `netguard-testdns-snapshot-v2.log`, `hashes.txt`.

- Natural-exit Node tests (no `process.exit`): cb-all/cb-simple/cb-family4/cb-timeout 10/10 rc=0 each, promises-all/promises-timeout 10/10, 200 concurrent promises 5/5, localhost 5/5, parent-fork IPC child natural exit 5/5 rc=0 signal=null, parent-exec child natural exit + connect EACCES 5/5.
- C loop: 200,000 and 2,000 `getaddrinfo`+`freeaddrinfo` iterations rc=0 (`LOOP_OK`).
- Probes: C 35/35, Python 12/12, Node 16/16 PASS. Guardrails rc=64 expected. Strict `selftest.sh` rerun `selftest-20261224T230241Z.log` `failures=0`; strict hashes unchanged.
- Vitest under v2: `notifications-security.test.ts` 7/7 tests rc=0; pair with `notifications-engine.test.ts` 49/49 tests rc=0 (74 synthetic fcm resolutions, 0 connect attempts to 142.250.185.78, no Channel closed).
- `env.json` `testdns_variant` updated: status `READY-v2`, hashes, v2 ABI compat note, v2 probes and validation.
