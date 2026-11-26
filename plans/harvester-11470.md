---
issue: 11470
repo: harvester/harvester
title: "[BUG] Lost VIP connection while upgrading single node from v1.8.2 to v1.9.0-rc6"
source: https://github.com/harvester/harvester/issues/11470
---

## Overview

During the upgrade, rke2's embedded helm-controller re-applies the `rke2-traefik` and `rke2-traefik-crd` charts. The `harvester-node-disk-manager-webhook` is already registered but has no endpoints yet, so it rejects the `chart-content-rke2-traefik*` ConfigMaps.

Before the fix, helm-controller still created the `helm-install-*` Job. Its pod waits forever in `ContainerCreating` for the missing ConfigMap, and later reconciles see that the Job exists and never create the ConfigMap again. Traefik is not installed, and the VIP is not reachable. The workaround was to delete the Job manually.

The fix is in helm-controller ([k3s-io/helm-controller#352](https://github.com/k3s-io/helm-controller/pull/352)): the Job is created only after its dependent resources (values Secret, content ConfigMap, ServiceAccount, ClusterRoleBinding) are created. It reaches Harvester through the rke2 bump:

| Harvester | rke2 | helm-controller |
| --- | --- | --- |
| `v1.9.0` (before the fix) | `v1.36.3+rke2r1` | `v0.17.7` |
| `v1.10.0-rc3` (with the fix) | `v1.36.6+rke2r1` | `v0.17.9` |

The original race is hard to hit (single node, slow disk). This plan does not upgrade. It uses a **ValidatingAdmissionPolicy** that blocks one chart-content ConfigMap, so the webhook rejection happens every time.

## Pre-suite Test Setup

### 1. Package a demo chart

On a machine with `helm`:

```bash
helm create demo && helm package demo && base64 -w0 demo-0.1.0.tgz > demo.b64
```

### 2. Block the chart-content ConfigMap

The policy only blocks the ConfigMap named `chart-content-vap-test`, so other ConfigMaps are not affected:

```bash
cat <<EOF | kubectl apply -f -
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: block-chart-content
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
    - apiGroups: [""]
      apiVersions: ["v1"]
      operations: ["CREATE"]
      resources: ["configmaps"]
  validations:
  - expression: "object.metadata.name != 'chart-content-vap-test'"
    message: "blocked for test"
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: block-chart-content
spec:
  policyName: block-chart-content
  validationActions: ["Deny"]
EOF
```

## Test Case 1: Job is not created until the chart-content ConfigMap can be created

### Steps

1. Complete the Pre-suite Test Setup.
2. Create a HelmChart with inline chart content:

   ```bash
   cat <<EOF | kubectl apply -f -
   apiVersion: helm.cattle.io/v1
   kind: HelmChart
   metadata:
     name: vap-test
     namespace: default
   spec:
     chartContent: $(cat demo.b64)
     targetNamespace: default
   EOF
   ```

3. On the control-plane node, check the helm-controller logs. helm-controller runs inside the `rke2-server` process, not in a pod:

   ```bash
   journalctl -u rke2-server -f | grep helm-controller
   ```

4. Check the ConfigMap, Job and pods:

   ```bash
   kubectl get cm chart-content-vap-test -n default
   kubectl get job,pod -n default | grep vap-test
   ```

5. Remove the policy. Do **not** delete the Job:

   ```bash
   kubectl delete validatingadmissionpolicybinding,validatingadmissionpolicy block-chart-content
   ```

6. Wait about 30 seconds (one requeue), then check the ConfigMap, Job and pods again:

   ```bash
   kubectl get cm chart-content-vap-test -n default
   kubectl get job,pod -n default | grep vap-test
   ```

### Expected Results

- In step 3, the ConfigMap creation is denied, and helm-controller requeues:

  ```
  level=error msg="error syncing 'default/vap-test': handler helm-controller-chart-registration: failed to create default/chart-content-vap-test /v1, Kind=ConfigMap for helm-controller-chart-registration default/vap-test: configmaps \"chart-content-vap-test\" is forbidden: ValidatingAdmissionPolicy 'block-chart-content' with binding 'block-chart-content' denied request: blocked for test, requeuing"
  ```

- In step 4, the ConfigMap does not exist, and **no Job or pod is created**:

  ```
  Error from server (NotFound): configmaps "chart-content-vap-test" not found
  ```

- In step 6, the ConfigMap and Job are created without manual action, and the chart is installed:

  ```
  NAME                     DATA   AGE
  chart-content-vap-test   1      8s

  job.batch/helm-install-vap-test   Complete   1/1           2s         12s
  pod/helm-install-vap-test-2l7ms      0/1     Completed   0          12s
  pod/vap-test-demo-65b86c5fdb-5wpv5   1/1     Running     0          11s
  ```

### Reference: result before the fix (v1.9.0)

In step 4, the Job is created even though the ConfigMap is denied. Its pod is stuck in `ContainerCreating`:

```
Error from server (NotFound): configmaps "chart-content-vap-test" not found

job.batch/helm-install-vap-test   Running   0/1           21s        22s
pod/helm-install-vap-test-wp2kq   0/1     ContainerCreating   0          22s
```

In step 6, nothing changes after the policy is removed. The ConfigMap is never created, and the pod stays stuck:

```
Error from server (NotFound): configmaps "chart-content-vap-test" not found

job.batch/helm-install-vap-test   Running   0/1           2m16s      2m17s
pod/helm-install-vap-test-wp2kq   0/1     ContainerCreating   0          2m17s
```

It recovers only after the Job is deleted manually:

```bash
kubectl delete jobs helm-install-vap-test -n default
```

```
NAME                     DATA   AGE
chart-content-vap-test   1      6s

job.batch/helm-install-vap-test   Complete   1/1           4s         10s
pod/helm-install-vap-test-r6q8m      0/1     Completed   0          10s
pod/vap-test-demo-65b86c5fdb-c2tgc   1/1     Running     0          8s
```

The fix was verified on `v1.10.0-rc3`, and the bug was reproduced on `v1.9.0`.

## Cleanup

```bash
kubectl delete helmchart vap-test -n default
```
