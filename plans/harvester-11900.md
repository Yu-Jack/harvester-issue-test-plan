---
issue: 11900
repo: harvester/harvester
title: "[ENHANCEMENT] Reduce the duplicated warnings `no maintenance-mode strategy for VM`"
source: https://github.com/harvester/harvester/issues/11900#issuecomment-6140514448
---

## Overview

The VM webhook logged a warning for every VM that has no `harvesterhci.io/maintain-mode-strategy` label. A missing label is a valid, documented state: it means `Migrate`, which is the UI default. The UI deliberately does not write the label for `Migrate`, and the drain code also treats a missing label as `Migrate`. As a result, every VM created from the UI with the default strategy produced a noisy warning.

The fix (PR #11901) makes the webhook log nothing when the label is missing. An **invalid** label value must still be rejected by the webhook.

This plan checks that:

- A VM without the label produces no maintenance-mode log in the webhook.
- A VM with a valid label works as before.
- An invalid label value is still rejected on update and on create.

## Pre-suite Test Setup

### Lab layout

| Item | Value |
| --- | --- |
| Harvester version | `v1.10.0-rc5` (includes PR #11901) |
| Nodes | `harverster1.dap.sys` (control-plane), `harvester2` (worker) |
| VM without label (default `Migrate`) | `default/vm-a` |
| VM with label `ShutdownAndRestartAfterEnable` | `alert-test/vm-b` |

### 1. Confirm the version and the webhook image

```bash
kubectl get settings.harvesterhci.io server-version -o jsonpath='{.value}{"\n"}'
kubectl -n harvester-system get deploy harvester-webhook -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'
```

```
v1.10.0-rc5
rancher/harvester-webhook:v1.10.0-rc5
```

### 2. Create the two VMs from the UI

1. Create `vm-a` in namespace `default`. Keep **Maintenance Strategy** at the default `Migrate`.
2. Create `vm-b` in namespace `alert-test`. Set **Maintenance Strategy** to `Shutdown and Restart After Enable` (or any non-`Migrate` value).
3. Restart the webhook pods first if you want a clean log, then create or restart the VMs so the log covers them.

### 3. Helper commands

Show the strategy label of every VM:

```bash
kubectl get vm -A -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,STRATEGY:".metadata.labels.harvesterhci\.io/maintain-mode-strategy"
```

Count maintenance-mode lines in each webhook pod:

```bash
for p in $(kubectl -n harvester-system get pod -l app.kubernetes.io/component=webhook-server -o name); do
  echo "$p: $(kubectl -n harvester-system logs $p | grep -ci 'maintenance\|maintain')"
done
```

## Test Case 1: VM without the label does not log a warning

Check that the webhook logs nothing about maintenance mode for a VM that has no `harvesterhci.io/maintain-mode-strategy` label.

### Steps
1. Make sure `vm-a` exists and has no strategy label (see helper command).
2. Stop and start `vm-a` (or restart it from the UI) so the webhook handles an update of the VM.
3. Run the log-count helper command on both webhook pods.
4. Look at the webhook log tail.

### Expected Results
- In step 1, `vm-a` has an empty strategy (`<none>`) and `vm-b` shows its label.

```
NS           NAME   STRATEGY
alert-test   vm-b   ShutdownAndRestartAfterEnable
default      vm-a   <none>
```

- In step 2, both VMIs were restarted after the webhook pods started (age about 4 minutes, webhook pods about 4 minutes).

```
NAMESPACE    NAME   AGE     PHASE     IP            NODENAME     READY
alert-test   vm-b   4m39s   Running   10.52.1.194   harvester2   True
default      vm-a   4m38s   Running   10.52.1.193   harvester2   True
```

- In step 3, no maintenance-mode line exists in either pod, so no warning is logged.

```
pod/harvester-webhook-777b4bcd57-gk2lv: 0
pod/harvester-webhook-777b4bcd57-vb6wz: 0
```

- In step 4, the only VM-related line is the unrelated PVC message. No line mentions the maintenance-mode strategy.

```
time="2026-12-23T06:09:00Z" level=info msg="PVC alert-test/vm-b-disk-0-jvumq is not related to the VM image, skip patch"
```

## Test Case 2: VM with a valid label keeps working

Check that a valid strategy label is accepted and the VM runs normally.

### Steps
1. Use `vm-b`, which was created from the UI with label `ShutdownAndRestartAfterEnable`.
2. Change the label of `vm-a` to the valid value `Shutdown`.
3. Add a harmless annotation to `vm-a`.
4. Check the strategy of all VMs and the webhook log count.

### Expected Results
- In step 1, `vm-b` is `Running` and `READY` is `True` (see the VMI table in Test Case 1).
- In step 2, the webhook accepts the valid value.

```bash
kubectl -n default label vm vm-a harvesterhci.io/maintain-mode-strategy=Shutdown --overwrite
```

```
virtualmachine.kubevirt.io/vm-a labeled
```

- In step 3, editing the VM is accepted.

```bash
kubectl -n default annotate vm vm-a test=1 --overwrite
```

```
virtualmachine.kubevirt.io/vm-a annotated
```

- In step 4, `vm-a` shows the new label and the webhook log count is still `0`.

```
NS           NAME         STRATEGY
alert-test   vm-b         ShutdownAndRestartAfterEnable
default      vm-a         Shutdown
default      vm-nolabel   <none>
pod/harvester-webhook-777b4bcd57-gk2lv: 0
pod/harvester-webhook-777b4bcd57-vb6wz: 0
```

## Test Case 3: Invalid label value is rejected on update

Check that the webhook still rejects an invalid `harvesterhci.io/maintain-mode-strategy` value when an existing VM is updated.

### Steps
1. Try to set the label of `vm-b` to `invalid-value` .
2. Optionally repeat from the UI with **Edit YAML**.
3. Check the webhook log count again.

### Expected Results
- In step 1, the request is denied with the expected message.

```bash
kubectl -n alert-test label vm vm-b harvesterhci.io/maintain-mode-strategy=invalid-value --overwrite
```

```
The request is invalid: metadata.labels[harvesterhci.io/maintain-mode-strategy]: invalid maintenance mode strategy: invalid-value
```

- In step 2, the UI shows the same error and the VM is not changed.
- In step 3, the count is still `0` for both pods (rejections come back to the client and are not logged as a missing-label warning).

## Test Case 4: Invalid label value is rejected on create

Check that creating a new VM with an invalid label value is denied, and that creating one without the label is allowed.

> Use a VM definition that does not clash with an existing VM. A copy of `vm-a` must get a new name, no `macAddress` (annotation `harvesterhci.io/mac-address` and `interfaces[].macAddress`) and no PVC that another VM already uses (use a `containerDisk` for `disk-0`). Otherwise other validators deny the request first and the label check is never reached.

### Steps
1. Export `vm-a`, remove server-set fields (`uid`, `resourceVersion`, `creationTimestamp`, `generation`, `finalizers`, `managedFields`, `status`), rename it, and remove the MAC address and the shared PVC as described above.
2. Save one copy as `a1.json` with label `harvesterhci.io/maintain-mode-strategy: invalid-value` (name `vm-invalid`):

   ```json
   {
     "apiVersion": "kubevirt.io/v1",
     "kind": "VirtualMachine",
     "metadata": {
       "annotations": {
         "harvesterhci.io/vmRunStrategy": "RerunOnFailure",
         "kubevirt.io/latest-observed-api-version": "v1",
         "kubevirt.io/storage-observed-api-version": "v1",
         "network.harvesterhci.io/ips": "[]"
       },
       "labels": {
         "harvesterhci.io/creator": "harvester",
         "harvesterhci.io/os": "linux",
         "harvesterhci.io/maintain-mode-strategy": "invalid-value"
       },
       "name": "vm-invalid",
       "namespace": "default"
     },
     "spec": {
       "runStrategy": "RerunOnFailure",
       "template": {
         "metadata": {
           "annotations": {
             "harvesterhci.io/sshNames": "[]",
             "kubevirt.io/pci-topology-version": "v3"
           },
           "labels": {
             "harvesterhci.io/vmName": "vm-a"
           }
         },
         "spec": {
           "affinity": {},
           "architecture": "amd64",
           "domain": {
             "cpu": {
               "cores": 1,
               "maxSockets": 1,
               "sockets": 1,
               "threads": 1
             },
             "devices": {
               "disks": [
                 {
                   "bootOrder": 1,
                   "disk": {
                     "bus": "virtio"
                   },
                   "name": "disk-0"
                 },
                 {
                   "disk": {
                     "bus": "virtio"
                   },
                   "name": "cloudinitdisk"
                 }
               ],
               "inputs": [
                 {
                   "bus": "usb",
                   "name": "tablet",
                   "type": "tablet"
                 }
               ],
               "interfaces": [
                 {
                   "masquerade": {},
                   "model": "virtio",
                   "name": "default"
                 }
               ]
             },
             "features": {
               "acpi": {
                 "enabled": true
               }
             },
             "firmware": {
               "serial": "8c894a4e-6736-4af8-8619-b6f90805e633",
               "uuid": "80556eb1-d3ca-45f9-bcc7-c0bf0593a540"
             },
             "machine": {
               "type": "q35"
             },
             "memory": {
               "guest": "1Gi"
             },
             "resources": {
               "limits": {
                 "cpu": "1",
                 "memory": "1Gi"
               },
               "requests": {
                 "cpu": "100m",
                 "memory": "682Mi"
               }
             }
           },
           "evictionStrategy": "LiveMigrateIfPossible",
           "hostname": "vm-a",
           "networks": [
             {
               "name": "default",
               "pod": {}
             }
           ],
           "terminationGracePeriodSeconds": 120,
           "volumes": [
             {
               "name": "disk-0",
               "containerDisk": {
                 "image": "quay.io/containerdisks/ubuntu:22.04"
               }
             },
             {
               "cloudInitNoCloud": {
                 "networkDataSecretRef": {
                   "name": "vm-a-otzuc"
                 },
                 "secretRef": {
                   "name": "vm-a-otzuc"
                 }
               },
               "name": "cloudinitdisk"
             }
           ]
         }
       }
     }
   }
   ```

3. Save another copy as `a0.json` without that label (name `vm-nolabel`):

   ```json
   {
     "apiVersion": "kubevirt.io/v1",
     "kind": "VirtualMachine",
     "metadata": {
       "annotations": {
         "harvesterhci.io/vmRunStrategy": "RerunOnFailure",
         "kubevirt.io/latest-observed-api-version": "v1",
         "kubevirt.io/storage-observed-api-version": "v1",
         "network.harvesterhci.io/ips": "[]"
       },
       "labels": {
         "harvesterhci.io/creator": "harvester",
         "harvesterhci.io/os": "linux"
       },
       "name": "vm-nolabel",
       "namespace": "default"
     },
     "spec": {
       "runStrategy": "RerunOnFailure",
       "template": {
         "metadata": {
           "annotations": {
             "harvesterhci.io/sshNames": "[]",
             "kubevirt.io/pci-topology-version": "v3"
           },
           "labels": {
             "harvesterhci.io/vmName": "vm-a"
           }
         },
         "spec": {
           "affinity": {},
           "architecture": "amd64",
           "domain": {
             "cpu": {
               "cores": 1,
               "maxSockets": 1,
               "sockets": 1,
               "threads": 1
             },
             "devices": {
               "disks": [
                 {
                   "bootOrder": 1,
                   "disk": {
                     "bus": "virtio"
                   },
                   "name": "disk-0"
                 },
                 {
                   "disk": {
                     "bus": "virtio"
                   },
                   "name": "cloudinitdisk"
                 }
               ],
               "inputs": [
                 {
                   "bus": "usb",
                   "name": "tablet",
                   "type": "tablet"
                 }
               ],
               "interfaces": [
                 {
                   "masquerade": {},
                   "model": "virtio",
                   "name": "default"
                 }
               ]
             },
             "features": {
               "acpi": {
                 "enabled": true
               }
             },
             "firmware": {
               "serial": "8c894a4e-6736-4af8-8619-b6f90805e633",
               "uuid": "80556eb1-d3ca-45f9-bcc7-c0bf0593a540"
             },
             "machine": {
               "type": "q35"
             },
             "memory": {
               "guest": "1Gi"
             },
             "resources": {
               "limits": {
                 "cpu": "1",
                 "memory": "1Gi"
               },
               "requests": {
                 "cpu": "100m",
                 "memory": "682Mi"
               }
             }
           },
           "evictionStrategy": "LiveMigrateIfPossible",
           "hostname": "vm-a",
           "networks": [
             {
               "name": "default",
               "pod": {}
             }
           ],
           "terminationGracePeriodSeconds": 120,
           "volumes": [
             {
               "name": "disk-0",
               "containerDisk": {
                 "image": "quay.io/containerdisks/ubuntu:22.04"
               }
             },
             {
               "cloudInitNoCloud": {
                 "networkDataSecretRef": {
                   "name": "vm-a-otzuc"
                 },
                 "secretRef": {
                   "name": "vm-a-otzuc"
                 }
               },
               "name": "cloudinitdisk"
             }
           ]
         }
       }
     }
   }
   ```

4. Create both with `kubectl create -f`.
5. Confirm the invalid VM was not created and the webhook log count is still `0`.

### Expected Results
- In step 2, the label is present in `a1.json`.

```
{'harvesterhci.io/creator': 'harvester', 'harvesterhci.io/os': 'linux', 'harvesterhci.io/maintain-mode-strategy': 'invalid-value'}
```

- In step 4, the invalid VM is denied by the webhook.

```bash
kubectl create -f a1.json
```

```
The request is invalid: metadata.labels[harvesterhci.io/maintain-mode-strategy]: invalid maintenance mode strategy: invalid-value
```

- In step 4, the VM without the label is accepted.

```bash
kubectl create -f a0.json
```

```
virtualmachine.kubevirt.io/vm-nolabel created
```

- In step 5, `vm-invalid` does not exist, `vm-nolabel` has no label, and the log count is `0` for both pods.

```
NS           NAME         STRATEGY
alert-test   vm-b         ShutdownAndRestartAfterEnable
default      vm-a         Shutdown
default      vm-nolabel   <none>
pod/harvester-webhook-777b4bcd57-gk2lv: 0
pod/harvester-webhook-777b4bcd57-vb6wz: 0
```

### Reference: result when the definition clashes with an existing VM

If the copy still uses the PVC or MAC address of `vm-a`, other validators deny the request before the label is checked. This is a test-data problem, not a failure of the fix.

```
The request is invalid: spec.templates.spec.volumes: PVC default/vm-a-disk-0-mfkus is already used by other VM, please use a shareable RWX volume.
```

```
Error from server (InternalError): error when creating "a1.json": admission webhook "validator.harvesterhci.io" denied the request: duplicate mac address present for vm vm-invalid for cluster network 
```

## Verification status

| Case | Status |
| --- | --- |
| 1. VM without label does not log a warning | Passed (VMs restarted after the webhook pods started) |
| 2. VM with a valid label keeps working | Passed |
| 3. Invalid label rejected on update | Passed (UI Edit YAML not run) |
| 4. Invalid label rejected on create | Passed |

## Cleanup

The tests changed `vm-a` and created `vm-nolabel`. Both were restored/removed after the run:

```bash
kubectl -n default label vm vm-a harvesterhci.io/maintain-mode-strategy-
kubectl -n default annotate vm vm-a test-
kubectl -n default delete vm vm-nolabel
```

```
virtualmachine.kubevirt.io/vm-a unlabeled
virtualmachine.kubevirt.io/vm-a annotated
virtualmachine.kubevirt.io "vm-nolabel" deleted
```

```
NS           NAME   STRATEGY
alert-test   vm-b   ShutdownAndRestartAfterEnable
default      vm-a   <none>
```
