---
issue: 10786
repo: harvester/harvester
title: "[BUG] Harvester CSI Driver controller sidecars crash with SELinux enforcing on guest cluster"
source: https://github.com/harvester/harvester/issues/10786#issuecomment-8026378332
---

## Overview

On an SELinux-enforcing RKE2 guest cluster, the `harvester-csi-driver-controllers` sidecars run as `container_t` and cannot connect to `/csi/csi.sock`, which is labelled `container_var_lib_t`. They crash with `permission denied`.

The fix ([harvester/charts#607](https://github.com/harvester/charts/pull/607)) adds an optional `podSecurityContext` chart value. **It is not enabled by default** (`{}`): on SELinux-enforcing clusters the user has to set `seLinuxOptions.type: spc_t`. A crash with default values is therefore expected.

## Affected and fixed chart versions

| Chart source | Without the fix (no `podSecurityContext`) | With the fix |
| --- | --- | --- |
| RKE2 bundled chart (used by guest clusters in this plan) | `0.1.3100` (app `v0.2.9`) and earlier | `0.1.3200` (app `v0.2.10`) and later, tested with `0.1.3501` (app `v0.2.12`) |
| Rancher apps chart | `110.0.2+up0.1.31`, `109.0.4+up0.1.31` and earlier | `110.0.3+up0.1.32` and later on the `110.x` line |

The issue was first reported on `109.0.1+up0.1.28`, and was still reproducible on `109.0.3+up0.1.30` and `109.0.4+up0.1.31`. On a chart without the fix, setting `podSecurityContext` has no effect. On a chart with the fix, the controllers still crash until the value is set.

The RKE2 rows come from inspecting the chart templates of `0.1.2600` to `0.1.3601`. Only `0.1.3501` was run on a cluster.

## Pre-suite Test Setup

### Lab layout

| Item | Value |
| --- | --- |
| Harvester | `v1.10.0-rc5` |
| Rancher | `v2.15.3` |
| Guest cluster | `test6`, RKE2 `v1.36.7+rke2r1`, one node with all roles |
| Guest node | `test6-pool1-6kv82-cpwfd`, 4 CPU, 8Gi, 30Gi disk |
| Guest OS image | `Rocky-9-GenericCloud.latest.x86_64.qcow2` (Rocky Linux 9.9) |
| SSH user | `rocky` |
| CSI chart | `harvester-csi-driver-0.1.3501` |
| Cloud provider image | `harvester-cloud-provider:v0.2.10` |

### 1. Create the VM image

In Harvester, **Images** > **Create**, using this URL:

```
https://dl.rockylinux.org/pub/rocky/9/images/x86_64/Rocky-9-GenericCloud.latest.x86_64.qcow2
```

### 2. Why the cloud provider config is needed

SELinux also blocks the Harvester cloud provider from reading its config file on the host ([harvester/harvester#10225](https://github.com/harvester/harvester/issues/10225)), and the CSI driver is not installed until it works. So use the secret-based cloud config, which is injected with **Additional Manifest** in step 4.

### 3. Rancher: machine pool and cloud-init

Reference for the SELinux setup: [harvester/harvester#10225 (comment)](https://github.com/harvester/harvester/issues/10225#issuecomment-5451993495).

Create an RKE2 cluster with the Harvester node driver. Select the image above, set **SSH User** to `rocky`, and paste this into the machine pool **User Data**. It installs `rke2-selinux` and the other prerequisites.

```yaml
#cloud-config
package_update: true
package_upgrade: false

packages:
  - qemu-guest-agent
  - container-selinux
  - iptables-nft
  - iptables-libs

write_files:
  - path: /etc/yum.repos.d/rancher-rke2-common-stable.repo
    permissions: '0644'
    content: |
      [rancher-rke2-common-stable]
      name=Rancher RKE2 Common (Stable)
      baseurl=https://rpm.rancher.io/rke2/stable/common/centos/9/noarch
      enabled=1
      gpgcheck=0
  - path: /etc/modules-load.d/k8s.conf
    permissions: '0644'
    content: |
      overlay
      br_netfilter
      ip_tables
  - path: /etc/sysctl.d/k8s.conf
    permissions: '0644'
    content: |
      net.bridge.bridge-nf-call-iptables  = 1
      net.bridge.bridge-nf-call-ip6tables = 1
      net.ipv4.ip_forward                 = 1

runcmd:
  - dnf install -y rke2-selinux
  - modprobe overlay
  - modprobe br_netfilter
  - modprobe ip_tables
  - sysctl --system
  - setsebool -P nis_enabled 1 || true
  - systemctl stop firewalld || true
  - systemctl disable firewalld || true
  - systemctl daemon-reload
  - systemctl enable --now qemu-guest-agent
  - systemctl enable --now auditd

# optional: your own login key
ssh_authorized_keys:
  - <your-ssh-public-key>
```

### 4. Rancher: Additional Manifest

First generate the cloud config on the Harvester side. `serviceAccountName` is the **guest cluster name**, and `namespace` is the Harvester namespace where the guest cluster VMs are created. Example for cluster `test6` in namespace `default`:

```bash
curl -k -X POST -H "Authorization: Bearer <token>" \
  "https://<harvester-vip>/v1/harvester/kubeconfig" \
  -H "Content-Type: application/json" \
  -d '{"namespace": "default", "serviceAccountName": "test6", "outputFormat": "yaml"}'
```

Example response (content shortened):

```yaml
write_files:
- encoding: b64
  content: YXBpVmVyc2lvbjogdjEK...   # <-- copy this one
  owner: root:root
  path: /etc/kubernetes/cloud-config
  permissions: '0600'
- encoding: b64
  content: YXBpVmVyc2lvbjogdjEK...
  owner: root:root
  path: /var/lib/rancher/rke2/etc/config-files/cloud-provider-config
  permissions: '0600'
```

> Important: copy the `content` of the entry whose `path` is `/etc/kubernetes/cloud-config`. It is already base64-encoded, so do not encode it again. It holds a service account token, so treat it as a secret.

Then in **Cluster Configuration** > **Additional Manifest**, paste this secret and replace `<content>` with the copied text. It must be in `kube-system`. Never put the token or the content in the issue.

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: hcp-cloud-config
  namespace: kube-system
type: Opaque
data:
  cloud-config: <content>
```

### 5. Rancher: Harvester Cloud Provider add-on

Set **Cloud Provider** to `Harvester`. In **Add-on: Harvester Cloud Provider**, set **Cloud Config Secret Name** to `hcp-cloud-config` and **Cloud Config Secret Key** to `cloud-config`. Leave **Cloud config file path** at its default.

### 6. Rancher: enable SELinux

Click **Edit as YAML**, add the setting below (keep the other keys), then create the cluster.

``` yaml
spec:
  rkeConfig:
    machineGlobalConfig:
      selinux: true
```

### 7. Apply the fix (only before Test Case 3, chart `0.1.3501`)

After Test Case 2, edit the cluster as YAML and add:

``` yaml
spec:
  rkeConfig:
    chartValues:
      harvester-csi-driver:
        podSecurityContext:
          seLinuxOptions:
            type: spc_t
```

Saving the cluster makes RKE2 re-apply the chart. Confirm on the guest cluster that the value arrived:

```bash
kubectl -n kube-system get helmchartconfig harvester-csi-driver -o jsonpath='{.spec.valuesContent}{"\n"}'
```

```
{"global":{"cattle":{"clusterId":"c-m-s8x6x96r"}},"podSecurityContext":{"seLinuxOptions":{"type":"spc_t"}}}
```

```bash
kubectl -n kube-system get pods | grep helm-install-harvester-csi-driver
```

```
helm-install-harvester-csi-driver-rml4h                 0/1     Completed   0             23s
```

```bash
kubectl -n kube-system get deploy harvester-csi-driver-controllers -o jsonpath='{.spec.template.spec.securityContext}{"\n"}'
```

```
{"seLinuxOptions":{"type":"spc_t"}}
```

### 8. Check that the installed chart contains the fix

On the guest cluster, read the chart version:

```bash
kubectl -n kube-system get deploy harvester-csi-driver-controllers -o jsonpath='{.metadata.labels.helm\.sh/chart}{"\n"}'
```

```
harvester-csi-driver-0.1.3501
```

The definitive check is that the chart template renders `podSecurityContext`. No output means the chart does not have the fix.

```bash
kubectl -n kube-system get helmchart harvester-csi-driver -o jsonpath='{.spec.chartContent}' | base64 -d \
  | tar -xzO -f - harvester-csi-driver/templates/deployment.yaml | grep -A3 podSecurityContext
```

```
      {{- with .Values.podSecurityContext }}
      securityContext:
        {{- toYaml . | nindent 8 }}
      {{- end }}
```

## Test Case 1: SELinux is really applied to the guest node

Check that SELinux is enforcing and RKE2 applies it to containers, otherwise the other cases prove nothing.

### Steps

1. SELinux mode, RKE2 setting, policy packages, containerd setting:

   ```bash
   getenforce
   sudo grep selinux /etc/rancher/rke2/config.yaml.d/50-rancher.yaml
   rpm -qa | grep -E "rke2-selinux|container-selinux"
   sudo grep enable_selinux /var/lib/rancher/rke2/agent/etc/containerd/config.toml
   ```

2. HelmChart used by the cluster:

   ```bash
   kubectl -n kube-system get helmchart harvester-csi-driver -o jsonpath='{.metadata.annotations.helm\.cattle\.io/chart-url}{"\n"}'
   ```

### Expected Results

- In step 1: Enforcing, selinux true, both packages installed, enable_selinux = true.

  ```
  Enforcing
    "selinux": true,
  container-selinux-2.250.0-1.el9.noarch
  rke2-selinux-0.24-1.el9.noarch
    enable_selinux = true
  ```

- In step 2: A chart that renders podSecurityContext.

  ```
  https://rke2-charts.rancher.io/assets/harvester-csi-driver/harvester-csi-driver-0.1.3501.tgz
  ```

## Test Case 2: Controllers crash with default values (chart 0.1.3501)

Check that the bug reproduces when no podSecurityContext is set.

### Steps

1. Controller pods:

   ```bash
   kubectl -n kube-system get pods | grep csi-driver-controllers
   ```

2. Pod securityContext:

   ```bash
   kubectl -n kube-system get deploy harvester-csi-driver-controllers -o jsonpath='{.spec.template.spec.securityContext}{"\n"}'
   ```

3. Sidecar log:

   ```bash
   kubectl -n kube-system logs <controller-pod> -c csi-attacher | grep 'permission denied'
   ```

4. Socket label:

   ```bash
   sudo ls -lZ /var/lib/kubelet/harvester-plugins/driver.harvesterhci.io/csi.sock
   ```

5. SELinux denial:

   ```bash
   sudo grep 'avc: *denied' /var/log/audit/audit.log | grep csi.sock | tail -1
   ```

### Expected Results

- In step 1: Controllers are not ready (Error / CrashLoopBackOff).

  ```
  harvester-csi-driver-controllers-6d685c7647-hmchd       2/4     Error       20 (98s ago)    6m5s
  harvester-csi-driver-controllers-6d685c7647-j6khv       2/4     Error       20 (16s ago)    6m5s
  harvester-csi-driver-controllers-6d685c7647-kf67p       2/4     Error       20 (19s ago)    6m5s
  ```

- In step 2: Empty.

  ```
  {}
  ```

- In step 3: permission denied on /csi/csi.sock.

  ```
  transport: Error while dialing: dial unix /csi/csi.sock: connect: permission denied
  ```

- In step 4: container_var_lib_t.

  ```
  srwxr-xr-x. 1 root root system_u:object_r:container_var_lib_t:s0 0 Dec 24 07:55 /var/lib/kubelet/harvester-plugins/driver.harvesterhci.io/csi.sock
  ```

- In step 5: container_t is denied write on the socket.

  ```
  type=AVC msg=audit(1798099286.008:4524): avc:  denied  { write } for  pid=39561 comm="csi-snapshotter" name="csi.sock" dev="vdb4" ino=84314281 scontext=system_u:system_r:container_t:s0:c612,c853 tcontext=system_u:object_r:container_var_lib_t:s0 tclass=sock_file permissive=0
  ```

## Test Case 3: Controllers recover with spc_t (chart 0.1.3501)

Check that setting podSecurityContext fixes the controllers while SELinux stays enforcing.

> Run after Test Case 2 and apply setup step 7 first.

### Steps

1. Controller pods:

   ```bash
   kubectl -n kube-system get pods | grep csi-driver-controllers
   ```

2. Pod securityContext:

   ```bash
   kubectl -n kube-system get deploy harvester-csi-driver-controllers -o jsonpath='{.spec.template.spec.securityContext}{"\n"}'
   ```

3. Process contexts (one replica shown):

   ```bash
   sudo ps -eZ | grep -E "csi-|harvester-csi"
   ```

4. No new denials, SELinux still enforcing:

   ```bash
   sudo grep 'avc: *denied' /var/log/audit/audit.log | grep csi.sock   # count entries newer than the new pods
   getenforce
   ```

### Expected Results

- In step 1: All 4/4 Running, no restarts.

  ```
  harvester-csi-driver-controllers-5fbf4b6c8-9ktp9        4/4     Running     0             102s
  harvester-csi-driver-controllers-5fbf4b6c8-c2hrv        4/4     Running     0             101s
  harvester-csi-driver-controllers-5fbf4b6c8-gwk5z        4/4     Running     0             101s
  ```

- In step 2: seLinuxOptions.type is spc_t.

  ```
  {"seLinuxOptions":{"type":"spc_t"}}
  ```

- In step 3: Sidecars run as spc_t.

  ```
  system_u:system_r:spc_t:s0:c311,c320 43393 ?     00:00:00 csi-resizer
  system_u:system_r:spc_t:s0:c59,c543 43425 ?      00:00:00 csi-provisioner
  system_u:system_r:spc_t:s0:c262,c512 43454 ?     00:00:00 csi-attacher
  system_u:system_r:spc_t:s0:c108,c541 43484 ?     00:00:00 csi-snapshotter
  ```

- In step 4: 0 new denials, Enforcing.

  ```
  denials after new pods: 0
  Enforcing
  ```

## Test Case 4: A volume can be provisioned, attached and used (chart 0.1.3501)

Check that CSI works end to end after the fix, not only that the pods are Running.

> Run after Test Case 3.

### Steps

1. Create a PVC and a pod that writes to it:

   ```bash
   cat <<'EOF' | kubectl create -f -
   apiVersion: v1
   kind: PersistentVolumeClaim
   metadata:
     name: selinux-test-pvc
     namespace: default
   spec:
     accessModes: ["ReadWriteOnce"]
     storageClassName: harvester
     resources:
       requests:
         storage: 1Gi
   ---
   apiVersion: v1
   kind: Pod
   metadata:
     name: selinux-test-pod
     namespace: default
   spec:
     containers:
     - name: test
       image: busybox:1.36
       command: ["sh", "-c", "echo hello-selinux > /data/test.txt && sync && sleep 86400"]
       volumeMounts:
       - name: data
         mountPath: /data
     volumes:
     - name: data
       persistentVolumeClaim:
         claimName: selinux-test-pvc
   EOF
   ```

2. PVC and pod status:

   ```bash
   kubectl get pvc,pod -n default
   ```

3. Read the data back:

   ```bash
   kubectl exec selinux-test-pod -- sh -c 'cat /data/test.txt; df -h /data'
   ```

### Expected Results

- In step 1: Created and Ready.

  ```
  persistentvolumeclaim/selinux-test-pvc created
  pod/selinux-test-pod created
  pod/selinux-test-pod condition met
  ```

- In step 2: Bound and 1/1 Running.

  ```
  NAME                                     STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   AGE
  persistentvolumeclaim/selinux-test-pvc   Bound    pvc-47ece026-ef5f-4047-b8d6-109f52e91ddc   1Gi        RWO            harvester      19s
  
  NAME                   READY   STATUS    RESTARTS   AGE
  pod/selinux-test-pod   1/1     Running   0          19s
  ```

- In step 3: hello-selinux, volume mounted on /data.

  ```
  hello-selinux
  Filesystem                Size      Used Available Use% Mounted on
  /dev/sda                973.4M    284.0K    957.1M   0% /data
  ```

`FailedAttachVolume` and `FailedMount` events can appear for a few seconds while the volume is being prepared. They resolve on retry.

## Verification status

| Case | Status |
| --- | --- |
| 1. SELinux applied to the guest node | Passed |
| 2. Controllers crash with default values | Passed (bug reproduced) |
| 3. Controllers recover with spc_t | Passed |
| 4. Volume provision, attach and read/write | Passed (resize and snapshot not run) |
| Non-SELinux cluster with default values | Not run yet |

## Cleanup

```bash
kubectl delete pod/selinux-test-pod pvc/selinux-test-pvc -n default
```
