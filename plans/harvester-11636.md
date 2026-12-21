---
issue: 11636
repo: harvester/harvester
title: "[BUG] Harvester UI creates mixed MIG profiles in an invalid order, causing NVIDIA exit code 23"
source: https://github.com/harvester/harvester/issues/11636
---

## Overview

When you select this mixed MIG geometry on an A100 40 GB in the Harvester UI:

- `MIG 1g.5gb` × 2
- `MIG 2g.10gb` × 1
- `MIG 3g.20gb` × 1

the UI writes `profileSpec` with the small profiles first (`1g.5gb`, then `2g.10gb`, then `3g.20gb`).

Before the fix, pcidevices created the MIG instances in the same order as `profileSpec`. It looked like it sorted the profiles, but it didn't. The fix ([harvester/pcidevices#335](https://github.com/harvester/pcidevices/pull/335)) sorts the profiles by profile ID before creating them, so the creation order no longer depends on the `profileSpec` (or UI) order. NVIDIA gives larger profiles smaller IDs (`3g.20gb` = 9, `2g.10gb` = 14, `1g.5gb` = 19), so the large profiles are created first.

An A100 40 GB has 8 slices (0–7). `3g.20gb` needs 4 contiguous slices, at `0:4` or `4:4`:

```
profileSpec order from the UI:  1g.5gb ×2  →  2g.10gb ×1  →  3g.20gb ×1
profile ID:                      19              14              9

═══════════════ Before the fix: created in profileSpec order ═══════════════

 Order: 1g → 1g → 2g → 3g

 Slice:   [ 0 ][ 1 ][ 2 ][ 3 ][ 4 ][ 5 ][ 6 ][ 7 ]
 ① 1g                          ■■■
 ② 1g                                    ■■■
 ③ 2g     ■■■■■■■■
 ───────────────────────────────────────────────────
 Result:  [ 2g     ][   ][   ][1g ][   ][1g ][   ]   (empty = free)

 ④ 3g needs 0:4 or 4:4
     0:4 → slices 0, 1 are used by 2g  ✗
     4:4 → slices 4, 6 are used by 1g  ✗
     4 slices are free, but not contiguous
     → exit code 23 → out-of-sync ❌

═════════ After the fix: sorted by profile ID (9 → 14 → 19) ═════════

 Order: 3g → 2g → 1g → 1g   (smaller ID = larger profile)

 Slice:   [ 0 ][ 1 ][ 2 ][ 3 ][ 4 ][ 5 ][ 6 ][ 7 ]
 ① 3g                          ■■■■■■■■■■■■■■■■■■
 ② 2g     ■■■■■■■■
 ③ 1g               ■■■
 ④ 1g                    ■■■
 ───────────────────────────────────────────────────
 Result:  [ 2g     ][1g ][1g ][        3g         ]
                                       → synced ✅
```

The "before" placement is from the real `nvidia-smi mig -lgi` output in the issue. The "after" placement is from the workaround result in the issue.

## Environment

- Harvester with the `pcidevices-controller` addon enabled
- NVIDIA A100 PCIe 40 GB

## Test Case 1: Small-first mixed MIG geometry from the UI is created successfully

### Steps

1. In the Harvester UI, configure these MIG profiles on the GPU:
   - `MIG 1g.5gb`: 2
   - `MIG 2g.10gb`: 1
   - `MIG 3g.20gb`: 1
2. Enable the MIG configuration.
3. Check the resource:

   ```bash
   kubectl get migconfigurations.devices.harvesterhci.io <name>
   ```

4. In the `nvidia-driver-runtime` pod, list the GPU instances:

   ```bash
   nvidia-smi mig -lgi -i 0
   ```

### Expected Results

**Before the fix**, the status is `out-of-sync`:

```
NAME                 NODE NAME   ADDRESS        ENABLED   STATUS        MESSAGE
node1-000004000      node1       0000:04:00.0   true      out-of-sync   failed creation for MIG 3g.20gb MIG configuration, please check if the requested and available resources match: error executing nvidia-smi mig -i 0000:04:00.0 -cgi 9 -C: error during command execution: command terminated with exit code 23
```

**With the fix:**

- The MigConfiguration status is `synced`, and there is no `exit code 23` error.
- `nvidia-smi mig -lgi` shows all four instances, for example:

  ```
  MIG 3g.20gb   Placement 4:4
  MIG 2g.10gb   Placement 0:2
  MIG 1g.5gb    Placement 2:1
  MIG 1g.5gb    Placement 3:1
  ```
