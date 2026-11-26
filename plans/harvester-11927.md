---
issue: 11927
repo: harvester/harvester
title: "[BUG] Seeder fails to label nodes when Redfish returns a \"/\" in the hardware model"
source: https://github.com/harvester/harvester/issues/11927
---

## Overview

On HPE Synergy nodes, Redfish reports the chassis model as `HPE 2SFF NVMe/SAS/uFF Backplane`. Before the fix, seeder only removed spaces and dots, so it tried to set the label value `HPE2SFFNVMe/SAS/uFFBackplane`. Kubernetes rejects this value, so the `manufacturer`, `model` and `serialNumber` labels are all missing from the node.

Real HPE hardware is not needed. This plan uses:

- **vBMC** (IPMI) on the libvirt host for the power management that seeder needs.
- A **fake Redfish server** (Python, stdlib only) that returns a chassis `Model` with `/` in it.
- The `redfishPort.harvesterhci.io` label on the Inventory, so seeder talks to the fake Redfish server on port `8443` instead of `443`.

## Pre-suite Test Setup

### Lab layout

| Item | Value |
| --- | --- |
| Hypervisor (libvirt host) | `192.168.122.1` |
| Harvester node under test | `harvester2` (libvirt domain `test4`) |
| IPMI (vBMC) | `192.168.122.1:623` |
| Fake Redfish | `https://192.168.122.1:8443` |

### 1. Run vBMC on the libvirt host

```bash
sudo docker run -d --name vbmc --net host \
    -v /var/run/libvirt:/var/run/libvirt \
    quay.io/metal3-io/vbmc
```

Find the domain of the Harvester node:

```bash
sudo virsh list --all
```

```
 Id   Name    State
-----------------------
 1    test5   running
 2    test4   running
```

Add **one** domain (the node under test) to vBMC and start it. Bind it to `0.0.0.0` (binding to `192.168.122.1` fails with `sendto` EPERM) and use port `623`:

```bash
docker exec -it vbmc bash
vbmc add test4 --address 0.0.0.0 --port 623 --username admin --password admin
vbmc start test4
vbmc list
```

```
+-------------+---------+---------+------+
| Domain name | Status  | Address | Port |
+-------------+---------+---------+------+
| test4       | running | 0.0.0.0 |  623 |
+-------------+---------+---------+------+
```

> IPMI always uses port `623`, whatever is set in the UI **Port** field, so vBMC must listen on `623`. One vBMC domain is enough for this test.

### 2. Run the fake Redfish server on the libvirt host

Create a working directory and a self-signed certificate:

```bash
mkdir -p ~/seeder-11927 && cd ~/seeder-11927
openssl req -x509 -newkey rsa:2048 -nodes -days 30 \
    -keyout key.pem -out cert.pem -subj "/CN=192.168.122.1"
```

Save the following as `fake_redfish.py`. It serves a Chassis with `Manufacturer: HPE`, `Model: HPE 2SFF NVMe/SAS/uFF Backplane` and `SerialNumber: CZ2D1F0ABC`. It accepts any username and password.

```python
#!/usr/bin/env python3
"""Minimal fake Redfish BMC for testing harvester-seeder node labelling (harvester#11927).

Stdlib only. Serves a Chassis whose Model contains "/" so the seeder
label sanitisation path is exercised.

Usage:
  python3 fake_redfish.py --bind 0.0.0.0 --port 8443 --cert cert.pem --key key.pem
Env overrides: RF_MANUFACTURER, RF_MODEL, RF_SERIAL
"""
import argparse
import json
import os
import ssl
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MANUFACTURER = os.environ.get("RF_MANUFACTURER", "HPE")
MODEL = os.environ.get("RF_MODEL", "HPE 2SFF NVMe/SAS/uFF Backplane")
SERIAL = os.environ.get("RF_SERIAL", "CZ2D1F0ABC")

R = "/redfish/v1"
CH = f"{R}/Chassis/1"

DOCS = {
    R: {
        "@odata.id": R, "@odata.type": "#ServiceRoot.v1_5_0.ServiceRoot",
        "Id": "RootService", "Name": "Fake Root Service", "RedfishVersion": "1.6.0",
        "UUID": "92384634-2938-2342-8820-489239905423",
        "Chassis": {"@odata.id": f"{R}/Chassis"},
        "Systems": {"@odata.id": f"{R}/Systems"},
        "SessionService": {"@odata.id": f"{R}/SessionService"},
        "Links": {"Sessions": {"@odata.id": f"{R}/SessionService/Sessions"}},
    },
    f"{R}/SessionService": {
        "@odata.id": f"{R}/SessionService", "Id": "SessionService", "Name": "Session Service",
        "ServiceEnabled": True, "Sessions": {"@odata.id": f"{R}/SessionService/Sessions"},
    },
    f"{R}/Chassis": {
        "@odata.id": f"{R}/Chassis", "Name": "Chassis Collection",
        "Members@odata.count": 1, "Members": [{"@odata.id": CH}],
    },
    CH: {
        "@odata.id": CH, "@odata.type": "#Chassis.v1_10_0.Chassis",
        "Id": "1", "Name": "Computer System Chassis", "ChassisType": "RackMount",
        "Manufacturer": MANUFACTURER, "Model": MODEL, "SerialNumber": SERIAL,
        "Status": {"State": "Enabled", "Health": "OK"},
        "Thermal": {"@odata.id": f"{CH}/Thermal"},
        "Power": {"@odata.id": f"{CH}/Power"},
        "NetworkAdapters": {"@odata.id": f"{CH}/NetworkAdapters"},
        "Links": {"ComputerSystems": [], "Drives": []},
    },
    f"{CH}/Thermal": {
        "@odata.id": f"{CH}/Thermal", "Id": "Thermal", "Name": "Thermal",
        "Temperatures": [{"MemberId": "0", "Name": "CPU1 Temp", "ReadingCelsius": 41,
                          "Status": {"State": "Enabled", "Health": "OK"}}],
        "Fans": [{"MemberId": "0", "Name": "Fan1", "Reading": 3000,
                  "Status": {"State": "Enabled", "Health": "OK"}}],
    },
    f"{CH}/Power": {
        "@odata.id": f"{CH}/Power", "Id": "Power", "Name": "Power",
        "PowerSupplies": [], "PowerControl": [],
    },
}

SESSIONS = {}


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body=None, headers=None):
        data = b"" if body is None else json.dumps(body).encode()
        self.send_response(code)
        if body is not None:
            self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("OData-Version", "4.0")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if data:
            self.wfile.write(data)

    def _path(self):
        p = self.path.split("?", 1)[0].rstrip("/")
        return p or "/"

    def do_GET(self):
        p = self._path()
        if p in DOCS:
            return self._send(200, DOCS[p])
        if p == f"{R}/SessionService/Sessions":
            return self._send(200, {"@odata.id": p, "Name": "Sessions",
                                    "Members": [{"@odata.id": f"{p}/{s}"} for s in SESSIONS]})
        if p.startswith(R):
            # any other collection (Systems, NetworkAdapters, ...) is empty
            return self._send(200, {"@odata.id": p, "Name": "Empty Collection",
                                    "Members@odata.count": 0, "Members": []})
        return self._send(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            self.rfile.read(length)
        if self._path() == f"{R}/SessionService/Sessions":
            sid = uuid.uuid4().hex[:8]
            token = uuid.uuid4().hex
            SESSIONS[sid] = token
            loc = f"{R}/SessionService/Sessions/{sid}"
            return self._send(201, {"@odata.id": loc, "Id": sid, "Name": "Session"},
                              {"X-Auth-Token": token, "Location": loc})
        return self._send(405, {"error": "method not allowed"})

    def do_DELETE(self):
        SESSIONS.pop(self._path().rsplit("/", 1)[-1], None)
        return self._send(204)

    def log_message(self, fmt, *args):
        print("%s %s" % (self.address_string(), fmt % args), flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bind", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8443)
    ap.add_argument("--cert", required=True)
    ap.add_argument("--key", required=True)
    a = ap.parse_args()
    srv = ThreadingHTTPServer((a.bind, a.port), Handler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(a.cert, a.key)
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    print(f"fake redfish on https://{a.bind}:{a.port}  model={MODEL!r}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
```

Start it:

```bash
python3 fake_redfish.py --bind 0.0.0.0 --port 8443 --cert cert.pem --key key.pem
```

Check that it answers:

```bash
curl -sk https://192.168.122.1:8443/redfish/v1/Chassis/1
```

The output must contain `"Model": "HPE 2SFF NVMe/SAS/uFF Backplane"`.

> To test other invalid values, set `RF_MODEL` (for example `RF_MODEL='Model (A),B'` or a value longer than 63 characters) and restart the server.

### 3. Enable the seeder add-on and create the BMC secret

Enable the `harvester-seeder` add-on as described in the [seeder docs](https://docs.harvesterhci.io/v1.9/advanced/addons/seeder).

Create the BMC credential secret (the values must match the vBMC user; the fake Redfish server accepts any value):

```bash
kubectl -n default create secret generic adminadmin \
    --from-literal=username=admin --from-literal=password=admin
```

### 4. Configure Out-of-band Access on the host

In the Harvester UI, go to **Hosts > harvester2 > Edit Config > Out-of-band Access** and set:

- Out-of-band Access: **Enabled**
- Host: `192.168.122.1`
- Port: `623`
- Insecure TLS: unchecked
- Secret: `default/adminadmin`
- Event: **Enabled**
- Polling Interval: `1m`

![test case 1](images/harvester-11927/1.png)

### 5. Point seeder's Redfish client to the fake server

The fake Redfish server listens on `8443`, not `443`. Add the `redfishPort.harvesterhci.io` label to the Inventory to override the Redfish port:

```bash
kubectl -n harvester-system label inventory harvester2 redfishPort.harvesterhci.io=8443 --overwrite
```

The Inventory should look like this:

```yaml
apiVersion: metal.harvesterhci.io/v1alpha1
kind: Inventory
metadata:
  annotations:
    metal.harvesterhci.io/local-inventory: "true"
    metal.harvesterhci.io/local-node-name: harvester2
  labels:
    redfishPort.harvesterhci.io: "8443"
  name: harvester2
  namespace: harvester-system
spec:
  baseboardSpec:
    connection:
      authSecretRef:
        name: adminadmin
        namespace: default
      host: 192.168.122.1
      insecureTLS: false
      port: 623
  events:
    enabled: true
    pollingInterval: 1m
```

The fake Redfish server log should show requests from the Harvester node (`GET /redfish/v1/Chassis/1`, and so on).

## Test Case 1: Node labels are set when the Redfish model contains `/`

### Steps

1. Complete the Pre-suite Test Setup.
2. Wait a few minutes (at least one polling interval) for seeder to reconcile.
3. Check the node labels:

   ```bash
   kubectl get nodes harvester2 -L manufacturer,model,serialNumber
   ```

4. Check the seeder logs:

   ```bash
   kubectl -n harvester-system logs deploy/harvester-seeder | grep -i "Invalid value"
   ```

5. Check the node events:

   ```bash
   kubectl get events -A --field-selector involvedObject.name=harvester2 | grep HarvesterHardwareDiscovery
   ```

### Expected Results

- The `manufacturer`, `model` and `serialNumber` labels are set. `/` in the model is replaced with `-`:

  ```
  NAME         STATUS   ROLES    AGE     VERSION          MANUFACTURER   MODEL                          SERIALNUMBER
  harvester2   Ready    <none>   2d21h   v1.36.6+rke2r1   HPE            HPE2SFFNVMe-SAS-uFFBackplane   CZ2D1F0ABC
  ```

- The seeder logs have no `Invalid value` error.
- `HarvesterHardwareDiscovery` events are created for the node, for example `ThermalHealth: CPU1 Temp reported temp: 41C`.

### Reference: result before the fix (v1.10.0-rc1)

The labels are empty:

```
NAME         STATUS   ROLES    AGE     VERSION          MANUFACTURER   MODEL   SERIALNUMBER
harvester2   Ready    <none>   2d21h   v1.36.6+rke2r1
```

The seeder logs show the reconcile error:

```json
{"level":"error","ts":"2026-11-26T01:45:00Z","msg":"Reconciler error","controller":"clusterevents","controllerGroup":"metal.harvesterhci.io","controllerKind":"Cluster","Cluster":{"name":"local","namespace":"harvester-system"},"namespace":"harvester-system","name":"local","error":"Node \"harvester2\" is invalid: metadata.labels: Invalid value: \"HPE2SFFNVMe/SAS/uFFBackplane\": a valid label must be an empty string or consist of alphanumeric characters, '-', '_' or '.', and must start and end with an alphanumeric character (e.g. 'MyValue',  or 'my_value',  or '12345', regex used for validation is '(([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9])?')"}
```

The fix was verified on `v1.10.0-rc3` (`rancher/harvester-seeder:v1.10.0-rc3`).
