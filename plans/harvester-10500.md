---
issue: 10500
repo: harvester/harvester
title: "[BUG] Changing the NDM filter may conflict with an already mounted device"
source: https://github.com/harvester/harvester/issues/10500#issuecomment-7936728109
---

## Overview

When an NDM exclude filter matches a provisioned disk, its BlockDevice can become `Inactive` while the disk remains mounted and in use by Longhorn. After a reboot, NDM may not remount it even though Longhorn still refers to the old path.

The ConfigMap webhook now rejects changes to `filters.yaml` that newly exclude a provisioned or provisioning BlockDevice. Matching uses the BlockDevice status available to the webhook and is best effort. A disk that is merely mounted manually is not necessarily provisioned and is not guaranteed to be protected.

**Upgrade limitation:** the scanner behavior is unchanged, and the webhook does not repair or reject existing conflicts on unrelated updates. Before upgrading, inspect the existing filters and remove any rules matching disks in use. Environment-variable filters and changes outside this ConfigMap are not covered by the new validation.

## Pre-suite Test Setup

Use an isolated test cluster and disposable disks without workloads or important data. Install both the new NDM and webhook images. Existing conflicting filters must be removed before the upgrade.

On the node under test, identify two extra disks and verify their device paths; do not assume `/dev/sda` is an extra disk:

| Disk | Purpose |
| --- | --- |
| `<provisioned-device>` | A Longhorn v1 disk that is `Active` and `Provisioned` |
| `<unprovisioned-device>` | A discovered, unprovisioned disk |

Save the current ConfigMap for later restoration and inspect the BlockDevices:

```bash
kubectl -n harvester-system get cm harvester-node-disk-manager -o yaml
kubectl -n longhorn-system get bd -o json | jq -r '.items[] | [.metadata.name, .spec.nodeName, .spec.provision, .status.provisionPhase, .status.state, .status.deviceStatus.devPath, (.status.deviceStatus.details.label // "")] | @tsv'
```

In the examples below, replace device paths and node names with the values from the test cluster. Use filter rules that do not match any other disk in use.

## Test Case 1: Reject a device filter for a provisioned disk

Check that a ConfigMap update cannot newly exclude a provisioned disk by its device path.

### Steps

1. Confirm the provisioned disk's path does not match the current filters.
2. Add its path to `excludeDevices`, retaining the existing unrelated rules:

   ``` yaml
   data:
     filters.yaml: |
       - hostname: "*"
         excludeDevices: ["<provisioned-device>"]
   ---
   kubectl -n harvester-system edit cm harvester-node-disk-manager
   ```

3. Check the ConfigMap, the BlockDevice, the mount, and the Longhorn disk.

### Expected Results

- In step 2 the webhook rejects the update and identifies the provisioned BlockDevice and matching filter.
- In step 3 the ConfigMap remains unchanged; the BlockDevice remains `Active` and `Provisioned`, and the disk remains mounted and in use.

## Test Case 2: Exclude an unprovisioned disk

Check that a newly excluded unprovisioned disk is still accepted and removed from BlockDevices.

### Steps

1. Confirm the second disk is unprovisioned and has a BlockDevice.
2. Add its path to `excludeDevices`, retaining unrelated existing rules:

   ``` yaml
   data:
     filters.yaml: |
       - hostname: "*"
         excludeDevices: ["<unprovisioned-device>"]
   ---
   kubectl -n harvester-system edit cm harvester-node-disk-manager
   ```

3. Check the ConfigMap and BlockDevices after the scanner runs.

### Expected Results

- In step 2 the update is accepted.
- In step 3 the excluded unprovisioned disk no longer has a BlockDevice CR. The provisioned disk remains `Active` and `Provisioned`.

## Test Case 3: Vendor and node-specific filters

Check that vendor filters are checked against provisioned disks only on matching nodes.

### Steps

1. Identify the provisioned disk's node and vendor from its BlockDevice status.
2. Add an `excludeVendors` rule matching that vendor for a different test node.
3. Change the rule to target the provisioned disk's node.

### Expected Results

- In step 2 the update is accepted if no provisioned disk on the targeted node matches the rule.
- In step 3 the update is rejected and identifies the matching provisioned BlockDevice.

## Test Case 4: Label filter for a provisioned disk

Check that a new label filter matching a provisioned disk's recorded filesystem label is rejected.

### Steps

1. Use a disposable, provisioned test disk whose disk-level filesystem label is nonempty. Confirm its BlockDevice status contains that label in `status.deviceStatus.details.label`; wait for a scan if necessary.
2. Add an `excludeLabels` rule matching that label.
3. Check the ConfigMap and BlockDevice.

### Expected Results

- In step 2 the webhook rejects the update and identifies the matching provisioned BlockDevice.
- In step 3 the ConfigMap remains unchanged and the disk remains `Active` and `Provisioned`.

## Test Case 5: A same-named ConfigMap in another namespace

Check that the provisioned-disk conflict check only applies to the ConfigMap used by NDM.

### Steps

1. Confirm there is no ConfigMap named `harvester-node-disk-manager` in the test namespace before creating one.
2. Create a same-named ConfigMap in that namespace with a valid `filters.yaml` that would match the provisioned disk.
3. Delete only the test ConfigMap created in step 2.

### Expected Results

- In step 2 the ConfigMap is accepted. NDM continues to use the ConfigMap in `harvester-system`, and the provisioned disk remains unchanged.

## Test Case 6: Exclude a disk after unprovisioning

Check that a filter can be added after a disk is removed from Harvester backend storage and unprovisioned.

### Steps

1. Confirm the disk can be safely removed. Remove it from the node's storage in the Harvester UI and wait for `spec.provision=false` and `status.provisionPhase=Unprovisioned`.
2. Add its device path to `excludeDevices`, retaining unrelated existing rules.
3. Check the ConfigMap and BlockDevice after the scanner runs.

### Expected Results

- In step 2 the update is accepted.
- In step 3 the unprovisioned BlockDevice CR is removed; the filter does not delete the physical disk or its data.

## Verification status

The previous test plan covered scanner upgrade protection, which is no longer part of this change. The following cases must be rerun against the webhook-only revision:

| Test Case | Result |
| --- | --- |
| 1. Reject a device filter for a provisioned disk | Not run yet |
| 2. Exclude an unprovisioned disk | Not run yet |
| 3. Vendor and node-specific filters | Not run yet |
| 4. Label filter for a provisioned disk | Not run yet |
| 5. Same-named ConfigMap in another namespace | Not run yet |
| 6. Exclude a disk after unprovisioning | Not run yet |

## Cleanup

Restore the original `harvester-system/harvester-node-disk-manager` ConfigMap filters. Remove only disposable test disks after confirming they are no longer in use.
