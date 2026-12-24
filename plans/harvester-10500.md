---
issue: 10500
repo: harvester/harvester
title: "[BUG] Changing the NDM filter may conflict with an already mounted device"
source: https://github.com/harvester/harvester/issues/10500#issuecomment-7936728109
---

## Overview

When a provisioned disk is excluded in the `filters.yaml` of the `harvester-node-disk-manager` ConfigMap, the NDM scanner no longer sees the disk and treats it as gone. The BlockDevice becomes `Inactive`, but the disk stays mounted and Longhorn keeps using it. After a reboot, NDM does not mount the disk again, but Longhorn still refers to the old path.

The fix in node-disk-manager does not apply exclude filters to BlockDevices which are provisioned or about to be provisioned:

- The ConfigMap webhook rejects `filters.yaml` changes which **newly** exclude such a BlockDevice. The disk has to be unprovisioned first. Disks already excluded by the old `filters.yaml` are not checked again, so unrelated changes are still possible.
- The scanner ignores matching exclude filters for such BlockDevices. This covers filters set before upgrading (and filters from env vars). It logs a warning and sets the `ExcludeFilterIgnored` condition on the BlockDevice. A BlockDevice already marked `Inactive` this way becomes `Active` again.

Three extra disks are used:

| Disk | Purpose |
| --- | --- |
| `/dev/sda` | Provisioned and excluded with the **old** NDM image (upgrade path) |
| `/dev/sdb` | Provisioned with the **new** NDM image, then excluded (webhook) |
| `/dev/sdc` | Not provisioned, excluded with the **new** NDM image |

## Pre-suite Test Setup

### Lab layout

| Item | Value |
| --- | --- |
| Harvester | A version without this fix (e.g. `v1.10.0`), Longhorn v1 storage |
| Node under test | `harverster1.dap.sys` |
| NDM images | The new release images with the fix, for both `node-disk-manager` and `node-disk-manager-webhook` |

### 1. Attach three disks to the node

On the libvirt host, attach three 1 GB disks to the node under test with [`attach_disk.sh`](https://github.com/harvester/ipxe-examples/blob/main/vagrant-pxe-harvester/attach_disk.sh) from `harvester/ipxe-examples`. It creates a qcow2 image next to the node's system disk and hot-plugs it on a virtio-scsi controller. Run it in the `vagrant-pxe-harvester` directory, the first argument is the node number (`harvester-node-<N>`):

```bash
./attach_disk.sh 0 1 sda
./attach_disk.sh 0 1 sdb
./attach_disk.sh 0 1 sdc
```

Check the disks are attached to the domain of the node:

```bash
virsh domblklist <domain of the node>
```

> Attach `sdb` and `sdc` only after the upgrade in Test Case 1, so that they are handled by the new image only.

### 2. Helper commands

BlockDevices with their state, provision phase and `ExcludeFilterIgnored` condition:

```bash
kubectl -n longhorn-system get bd -o json | jq -r '.items[] | [.metadata.name, .status.deviceStatus.devPath, .status.state, .status.provisionPhase, ((.status.conditions // []) | map(select(.type == "ExcludeFilterIgnored")) | .[0] | if . == null then "-" else .status end)] | @tsv'
```

Edit the filters:

```bash
kubectl -n harvester-system edit cm harvester-node-disk-manager
```

Mounts on the node:

```bash
lsblk -o NAME,SIZE,FSTYPE,MOUNTPOINTS /dev/sda /dev/sdb /dev/sdc
```

## Test Case 1: Upgrade path, a disk excluded before the fix becomes active again

Check that a provisioned disk excluded with the old NDM, which marked it `Inactive`, becomes `Active` again after upgrading to the fix, and stays mounted.

### Steps

1. With the **old** NDM image, add `/dev/sda` as a Longhorn v1 disk in the Harvester UI (**Hosts** > **Edit Config** > **Storage**) and wait until it is provisioned.
2. Exclude `/dev/sda`:

   Edit the `harvester-node-disk-manager` ConfigMap:

   ``` yaml
   data:
     filters.yaml: |
       - hostname: "*"
         excludeLabels: ["COS_*", "HARV_*"]
         excludeDevices: ["/dev/sda"]
   ---
   kubectl -n harvester-system edit cm harvester-node-disk-manager
   ```

3. Check the BlockDevice, the mount and the Longhorn disk.
4. Upgrade NDM and its webhook to the new release images with the fix. Remember to update **both** images:

   ```bash
   kubectl -n harvester-system set image ds/harvester-node-disk-manager '*=<new node-disk-manager release image>'
   kubectl -n harvester-system set image deploy/harvester-node-disk-manager-webhook '*=<new node-disk-manager-webhook release image>'
   ```

5. Check the BlockDevice, the mount, the Longhorn disk and the NDM log again.

### Expected Results

- In step 3 the bug is reproduced: the BlockDevice is `Inactive` but still `Provisioned`, `/dev/sda` is still mounted, and the Longhorn disk is still `Ready` and `Schedulable`. The NDM log shows:

  ```
  level=info msg="Block device /dev/sda ignored by device path filter and rules: device paths: [/dev/sda]"
  level=info msg="Skip inactive or corrupted device 9025b533-c65a-4c0e-9415-ec227981cb78"
  ```

- In step 5 the BlockDevice is `Active` again, and the condition `ExcludeFilterIgnored` is `True`:

  ```
  9025b533-c65a-4c0e-9415-ec227981cb78	/dev/sda	Active	Provisioned	True
  ```

  ```yaml
  - lastUpdateTime: "2026-12-22T03:38:19Z"
    message: 'The device matches the device path filter (device paths: [/dev/sda]),
      which is ignored because the device is provisioned. Unprovision the device before
      excluding it.'
    reason: DeviceProvisioned
    status: "True"
    type: ExcludeFilterIgnored
  ```

- The NDM log shows:

  ```
  level=info msg="Reactivating block device" name=9025b533-c65a-4c0e-9415-ec227981cb78
  level=warning msg="Device matches an exclude filter but is provisioned, ignoring the filter. Unprovision the device before excluding it" device=/dev/sda filter="device path filter (device paths: [/dev/sda])" name=9025b533-c65a-4c0e-9415-ec227981cb78
  ```

- `/dev/sda` is still mounted, and the Longhorn disk is still `Ready`:

  ```
  NAME SIZE FSTYPE MOUNTPOINTS
  sda    1G ext4   /var/lib/harvester/extra-disks/9025b533-c65a-4c0e-9415-ec227981cb78
  ```

## Test Case 2: Upgrade path, the disk is mounted again after a reboot

Check that the disk of Test Case 1 is mounted again after a reboot, while the filter still matches it.

### Steps

1. Continue from Test Case 1. Keep `/dev/sda` in `excludeDevices`.
2. Reboot the node.
3. Check the BlockDevice, the mount and the Longhorn disk.

### Expected Results

- The BlockDevice of `/dev/sda` is `Active` and `Provisioned`, `ExcludeFilterIgnored` is `True`:

  ```
  9025b533-c65a-4c0e-9415-ec227981cb78	/dev/sda	Active	Provisioned	True
  ```

- NDM mounts `/dev/sda` again, although the filter matches it. The NDM log shows:

  ```
  level=warning msg="Device matches an exclude filter but is provisioned, ignoring the filter. Unprovision the device before excluding it" device=/dev/sda filter="device path filter (device paths: [/dev/sda, /dev/sdb, /dev/sdc])" name=9025b533-c65a-4c0e-9415-ec227981cb78
  level=info msg="Mount device 9025b533-c65a-4c0e-9415-ec227981cb78 to /var/lib/harvester/extra-disks/9025b533-c65a-4c0e-9415-ec227981cb78"
  ```

  ```
  NAME SIZE FSTYPE MOUNTPOINTS
  sda    1G ext4   /var/lib/harvester/extra-disks/9025b533-c65a-4c0e-9415-ec227981cb78
  ```

- The disk is not formatted again: the filesystem UUID is unchanged, and the Longhorn disk keeps its `diskUUID` and is `Ready` and `Schedulable`. If replicas were on the disk, they are healthy.

> `/dev/sdX` names can change across reboots (here `/dev/sdb` and `/dev/sdc` swapped). The BlockDevice is matched by filesystem UUID or WWN, not by the name, so a provisioned disk stays protected whatever name it gets.

## Test Case 3: The webhook rejects excluding a provisioned disk

Check that the webhook rejects a `filters.yaml` change that newly excludes a provisioned disk.

### Steps

1. With the new image, attach `/dev/sdb`, add it as a Longhorn v1 disk in the Harvester UI and wait until it is provisioned.
2. Add `/dev/sdb` to `excludeDevices`:

   Edit the `harvester-node-disk-manager` ConfigMap:

   ``` yaml
   data:
     filters.yaml: |
       - hostname: "*"
         excludeLabels: ["COS_*", "HARV_*"]
         excludeDevices: ["/dev/sda", "/dev/sdb"]
   ---
   kubectl -n harvester-system edit cm harvester-node-disk-manager
   ```

### Expected Results

- The update is rejected, and the message names the BlockDevice, the node and the matching filter:

  ```
  error: configmaps "harvester-node-disk-manager" could not be patched: admission webhook "validator.harvester-system.harvester-node-disk-manager-webhook" denied the request: Internal error occurred: invalid filters.yaml: the filters exclude provisioned block devices, unprovision them first: b713e4e7-6b42-4cef-bdde-34a3fb93a33b (/dev/sdb on node harverster1.dap.sys, matched by device path filter with device paths: [/dev/sda, /dev/sdb])
  ```

- `/dev/sda` is not reported, because the old `filters.yaml` already excludes it.
- The ConfigMap is unchanged. The BlockDevice of `/dev/sdb` stays `Active` without the `ExcludeFilterIgnored` condition:

  ```
  b713e4e7-6b42-4cef-bdde-34a3fb93a33b	/dev/sdb	Active	Provisioned	-
  ```

## Test Case 4: An unprovisioned disk can still be excluded

Check that a disk that is not provisioned can still be excluded, and that disks already excluded don't block the change.

### Steps

1. With the new image, attach `/dev/sdc`. Do **not** provision it.
2. Add `/dev/sdc` to `excludeDevices`:

   Edit the `harvester-node-disk-manager` ConfigMap:

   ``` yaml
   data:
     filters.yaml: |
       - hostname: "*"
         excludeLabels: ["COS_*", "HARV_*"]
         excludeDevices: ["/dev/sda", "/dev/sdc"]
   ---
   kubectl -n harvester-system edit cm harvester-node-disk-manager
   ```

3. Check the BlockDevices and the NDM log.

### Expected Results

- The update is accepted, although `/dev/sda` (provisioned) is still in `excludeDevices`: the old `filters.yaml` already excludes it.
- There is no BlockDevice for `/dev/sdc`, and `/dev/sdc` is not mounted. The NDM log shows:

  ```
  level=info msg="Block device /dev/sdc ignored by device path filter and rules: device paths: [/dev/sda, /dev/sdc]"
  ```

- The `ExcludeFilterIgnored` message of `/dev/sda` shows the new rules:

  ```yaml
  - lastUpdateTime: "2026-12-22T03:42:15Z"
    message: 'The device matches the device path filter (device paths: [/dev/sda,
      /dev/sdc]), which is ignored because the device is provisioned. Unprovision
      the device before excluding it.'
    reason: DeviceProvisioned
    status: "True"
    type: ExcludeFilterIgnored
  ```

## Test Case 5: The condition is cleared when the filter is removed

Check that the `ExcludeFilterIgnored` condition is cleared once the filter no longer matches the disk.

> Run this case after Test Case 2. Once `/dev/sda` is removed from `excludeDevices`, the webhook does not allow adding it back, and the upgrade path setup can only be created again with the old image.

### Steps

1. Remove `/dev/sda` from `excludeDevices`.
2. Check the BlockDevice of `/dev/sda`.
3. Add `/dev/sda` to `excludeDevices` again.

### Expected Results

- In step 1 the update is accepted.
- In step 2 the BlockDevice is `Active` and `Provisioned`, `/dev/sda` is still mounted, and `ExcludeFilterIgnored` is `False` with empty reason and message:

  ```yaml
  - lastUpdateTime: "2026-12-22T04:06:22Z"
    status: "False"
    type: ExcludeFilterIgnored
  ```

- In step 3 the update is rejected by the webhook, like in Test Case 3, because the old `filters.yaml` no longer excludes `/dev/sda`:

  ```
  Error from server (InternalError): admission webhook "validator.harvester-system.harvester-node-disk-manager-webhook" denied the request: Internal error occurred: invalid filters.yaml: the filters exclude provisioned block devices, unprovision them first: 9025b533-c65a-4c0e-9415-ec227981cb78 (/dev/sda on node harverster1.dap.sys, matched by device path filter with device paths: [/dev/sda, /dev/sdb, /dev/sdc])
  ```

## Test Case 6: A disk can be excluded after it is unprovisioned

Check that a disk can be excluded once it is unprovisioned, and that its BlockDevice is then removed.

### Steps

1. Remove `/dev/sdb` from the disks of the node in the Harvester UI (this sets `spec.provision: false` on its BlockDevice). Wait until its BlockDevice is `Unprovisioned`.
2. Add `/dev/sdb` to `excludeDevices`:

   Edit the `harvester-node-disk-manager` ConfigMap:

   ``` yaml
   data:
     filters.yaml: |
       - hostname: "*"
         excludeLabels: ["COS_*", "HARV_*"]
         excludeDevices: ["/dev/sda", "/dev/sdb", "/dev/sdc"]
   ---
   kubectl -n harvester-system edit cm harvester-node-disk-manager
   ```

### Expected Results

- In step 1 the disk is removed from the Longhorn node and unmounted:

  ```
  NAME FSTYPE MOUNTPOINTS
  sdb  ext4
  ```

- In step 2 the update is accepted. The BlockDevice of `/dev/sdb` is removed and is not created again:

  ```
  9025b533-c65a-4c0e-9415-ec227981cb78	/dev/sda	Active	Provisioned	True
  ```

  ```
  level=info msg="Block device /dev/sdb ignored by device path filter and rules: device paths: [/dev/sda, /dev/sdb, /dev/sdc]"
  ```

## Test Case 7: Vendor filters and per-node filters

Check that vendor filters are checked too, and that a filter is only checked against the nodes matching its `hostname`.

### Steps

1. Add a vendor filter for all nodes that matches the provisioned disks (`QEMU` in a libvirt lab):

   Edit the `harvester-node-disk-manager` ConfigMap:

   ``` yaml
   data:
     filters.yaml: |
       - hostname: "*"
         excludeLabels: ["COS_*", "HARV_*"]
         excludeVendors: ["QEMU"]
   ---
   kubectl -n harvester-system edit cm harvester-node-disk-manager
   ```

2. Exclude the path of a provisioned disk (`/dev/sdb` on `harverster1.dap.sys`) and the vendor, but only for **another** node:

   Edit the `harvester-node-disk-manager` ConfigMap:

   ``` yaml
   data:
     filters.yaml: |
       - hostname: "*"
         excludeLabels: ["COS_*", "HARV_*"]
         excludeDevices: ["/dev/sda", "/dev/sdc"]
       - hostname: "harvester2"
         excludeDevices: ["/dev/sdb"]
         excludeVendors: ["QEMU"]
   ---
   kubectl -n harvester-system edit cm harvester-node-disk-manager
   ```

3. Exclude the same path for the node where it is provisioned:

   Edit the `harvester-node-disk-manager` ConfigMap:

   ``` yaml
   data:
     filters.yaml: |
       - hostname: "*"
         excludeLabels: ["COS_*", "HARV_*"]
         excludeDevices: ["/dev/sda", "/dev/sdc"]
       - hostname: "harverster1.dap.sys"
         excludeDevices: ["/dev/sdb"]
   ---
   kubectl -n harvester-system edit cm harvester-node-disk-manager
   ```

4. Restore the filters of step 1 without `excludeVendors`.

### Expected Results

- In step 1 the update is rejected. The message lists the provisioned BlockDevices of all nodes, `matched by vendor filter`. `/dev/sda` is not listed, because the old `filters.yaml` already excludes it:

  ```
  Error from server (InternalError): admission webhook "validator.harvester-system.harvester-node-disk-manager-webhook" denied the request: Internal error occurred: invalid filters.yaml: the filters exclude provisioned block devices, unprovision them first: b713e4e7-6b42-4cef-bdde-34a3fb93a33b (/dev/sdb on node harverster1.dap.sys, matched by vendor filter with vendors: [QEMU])
  ```

- In step 2 the update is accepted: filters are only checked against the BlockDevices of the nodes that match `hostname`. The BlockDevices on `harverster1.dap.sys` stay `Active`.
- In step 3 the update is rejected:

  ```
  Error from server (InternalError): admission webhook "validator.harvester-system.harvester-node-disk-manager-webhook" denied the request: Internal error occurred: invalid filters.yaml: the filters exclude provisioned block devices, unprovision them first: b713e4e7-6b42-4cef-bdde-34a3fb93a33b (/dev/sdb on node harverster1.dap.sys, matched by device path filter with device paths: [/dev/sda, /dev/sdc, /dev/sdb])
  ```

## Test Case 8: Unprovision a disk already matched by an ignored filter (Known Limitation)

Check what happens when an already excluded, provisioned disk is unprovisioned, and verify that the filter takes effect after a subsequent scan.

> Run this case after Test Case 2 and before Test Case 5. Confirm the disk can be safely removed from Longhorn before proceeding. Recreate the upgrade-path setup before running Test Case 5.

### Steps

1. Keep `/dev/sda` in `excludeDevices`. Confirm that its BlockDevice is `Provisioned` and has `ExcludeFilterIgnored=True`.
2. Remove the disk from the node's storage in the Harvester UI and wait until `spec.provision` is `false` and `status.provisionPhase` is `Unprovisioned`.
3. Check whether the BlockDevice and its `ExcludeFilterIgnored` condition remain. Inspect the node's NDM logs for scanner wake events around the unprovisioning.
4. If the BlockDevice remains, trigger a scan by adding an annotation to the filter ConfigMap:

   ```bash
   kubectl -n harvester-system annotate cm harvester-node-disk-manager ndm-test-rescan=true --overwrite
   ```

5. Check the BlockDevice again, then remove the test annotation:

   ```bash
   kubectl -n harvester-system annotate cm harvester-node-disk-manager ndm-test-rescan-
   ```

### Expected Results

- In step 2 the disk is unprovisioned. BlockDevice changes do not themselves wake the scanner, so if no later event triggers a scan, the BlockDevice can remain `Active` with `ExcludeFilterIgnored=True` until the next scan. This is a known limitation, not a guarantee that the BlockDevice will remain: another event may already have triggered a scan.
- In step 5, after the scan completes with `/dev/sda` still excluded, the unprovisioned BlockDevice CR is removed. The filter does not delete the physical disk or its data.

### Observed result

On Longhorn V1, the last scanner wake occurred at 12:01:59 (UTC+8), before the unprovisioning log at 12:02:03. The BlockDevice was subsequently observed as `Unprovisioned` with `ExcludeFilterIgnored=True`, and no later scanner wake was present in the inspected logs.

## Verification status

Verified on `v1.10.0-rc5` with NDM images that include the fix:

| Test Case | Result |
| --- | --- |
| 1. Upgrade path, disk becomes active again | Passed |
| 2. Upgrade path, mounted again after a reboot | Passed |
| 3. Webhook rejects excluding a provisioned disk | Passed |
| 4. Unprovisioned disk can still be excluded | Passed |
| 5. Condition is cleared | Passed |
| 6. Exclude after unprovision | Passed |
| 7. Vendor filters and per-node filters | Passed (only `harverster1.dap.sys` has provisioned extra disks) |
| 8. Unprovision an already excluded disk | Not run yet (subsequent scan and removal); stale BlockDevice and condition observed |

## Cleanup

Restore the filters:

``` yaml
data:
  filters.yaml: |
    - hostname: "*"
      excludeLabels: ["COS_*", "HARV_*"]
---
kubectl -n harvester-system edit cm harvester-node-disk-manager
```

Remove the extra disks from the node in the Harvester UI, then detach them on the libvirt host:

```bash
virsh detach-disk <domain of the node> sda --live
virsh detach-disk <domain of the node> sdb --live
virsh detach-disk <domain of the node> sdc --live
```
