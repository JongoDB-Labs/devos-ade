"""A stand-in for Amazon Bedrock's control plane, for tests/e2e/run.sh (standard library only, JON-859 item 7).

It answers the three calls lib/model_browser_bedrock.py makes (ListFoundationModels, ListInferenceProfiles and
GetInferenceProfile) as Bedrock's REST API does, for the region each request was signed for (its SigV4 scope):
  us-east-1  e2e.ondemand-v1 on demand, and three models called only through an inference profile: e2e.confirm-v1
             (AWS has us.e2e.confirm-v1), e2e.global-v1 (only global.e2e.global-v1) and e2e.gone-v1 (no profile at all)
  us-west-2  e2e.west-v1 on demand, and e2e.westprof-v1 through us.e2e.westprof-v1
  eu-west-1  a region the account has not turned on (UnrecognizedClientException)
  the rest   no model
MODE says what the key may do:
  listed    list the profiles (and get one by its id)
  unlisted  not list them (AccessDeniedException), but get one by its id (ResourceNotFoundException when AWS has none)
  sealed    neither
Anything else is refused: 404, or 405 for a method other than GET. Every request is logged "REGION METHOD PATH".

Usage:
  python3 -I fake-bedrock.py serve MODE PORT_FILE LOG_FILE
      the stand-in alone, on a loopback port the kernel picks (written to PORT_FILE once it listens)
  python -I fake-bedrock.py run SCRIPT REGION
      in LiteLLM's image, with no network: for each MODE, the stand-in on loopback and SCRIPT
      (lib/model_browser_bedrock.py) run against it, with a made-up key and no AWS setting of the image's; one JSON line
      per MODE: {"mode", "rc", "out": what SCRIPT printed, "requests": the requests the stand-in got}
  python3 -I fake-bedrock.py check RUNS
      what run printed (RUNS), checked: one line per MODE, "PASS|FAIL<tab>MODE<tab>what was seen or wrong"
"""
import json
import os
import re
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

MODES = ("listed", "unlisted", "sealed")
MODELS = {
    "us-east-1": (("e2e.ondemand-v1", "ON_DEMAND"), ("e2e.confirm-v1", "INFERENCE_PROFILE"),
                  ("e2e.global-v1", "INFERENCE_PROFILE"), ("e2e.gone-v1", "INFERENCE_PROFILE")),
    "us-west-2": (("e2e.west-v1", "ON_DEMAND"), ("e2e.westprof-v1", "INFERENCE_PROFILE")),
}
PROFILES = {
    "us-east-1": {"us.e2e.confirm-v1": "e2e.confirm-v1", "global.e2e.global-v1": "e2e.global-v1"},
    "us-west-2": {"us.e2e.westprof-v1": "e2e.westprof-v1"},
}
OFF = ("eu-west-1",)
SCOPE = re.compile(r"Credential=[^/,]+/[0-9]{8}/([a-z0-9-]{1,40})/bedrock/aws4_request")
ACCOUNT = "0" * 12   # (made up; built here, so no account number is written in the repository)


def arn(region, account, what):
    return ":".join(("arn", "aws", "bedrock", region, account, what))


def model(region, mid, kind):
    return {"modelArn": arn(region, "", "foundation-model/" + mid), "modelId": mid, "modelName": "E2E " + mid,
            "providerName": "E2E", "inputModalities": ["TEXT"], "outputModalities": ["TEXT"],
            "responseStreamingSupported": True, "inferenceTypesSupported": [kind], "modelLifecycle": {"status": "ACTIVE"}}


def profile(region, pid, mid):
    return {"inferenceProfileName": pid, "inferenceProfileArn": arn(region, ACCOUNT, "inference-profile/" + pid),
            "models": [{"modelArn": arn(region, "", "foundation-model/" + mid)}], "inferenceProfileId": pid,
            "status": "ACTIVE", "type": "SYSTEM_DEFINED"}


class H(BaseHTTPRequestHandler):
    def _send(self, code, body, error=None):
        raw = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        if error:
            self.send_header("x-amzn-ErrorType", error)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(raw)

    def _refuse(self, code, error, message):
        self._send(code, {"message": message}, error)

    def _log(self, region):
        self.server.note(f"{region or '-'} {self.command} {self.path[:200]}")

    def do_GET(self):
        m = SCOPE.search(self.headers.get("Authorization") or "")
        region = m.group(1) if m else ""
        self._log(region)
        if not region or region in OFF:
            return self._refuse(403, "UnrecognizedClientException", "The security token included in the request is invalid.")
        url = urlsplit(self.path)
        mode = self.server.mode
        if url.path == "/foundation-models":
            return self._send(200, {"modelSummaries": [model(region, mid, kind) for mid, kind in MODELS.get(region, ())]})
        if url.path == "/inference-profiles":
            if mode != "listed":
                return self._refuse(403, "AccessDeniedException", "not allowed to perform bedrock:ListInferenceProfiles")
            kind = (parse_qs(url.query).get("type") or [""])[0]
            have = PROFILES.get(region, {}) if kind == "SYSTEM_DEFINED" else {}
            return self._send(200, {"inferenceProfileSummaries": [profile(region, p, mid) for p, mid in have.items()]})
        if url.path.startswith("/inference-profiles/"):
            if mode == "sealed":
                return self._refuse(403, "AccessDeniedException", "not allowed to perform bedrock:GetInferenceProfile")
            pid = unquote(url.path[len("/inference-profiles/"):])
            mid = PROFILES.get(region, {}).get(pid)
            if mid is None:
                return self._refuse(404, "ResourceNotFoundException", "The inference profile was not found.")
            return self._send(200, profile(region, pid, mid))
        return self._refuse(404, "UnknownOperationException", "the stand-in has no such call")

    def _not_get(self):
        self._log("")
        self._refuse(405, "UnknownOperationException", "the stand-in only answers GET")

    do_POST = do_PUT = do_DELETE = do_PATCH = do_HEAD = do_OPTIONS = _not_get

    def log_message(self, *args):
        pass


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128   # (the script asks up to 16 regions at once)

    def __init__(self, mode, log_file=None):
        super().__init__(("127.0.0.1", 0), H)
        self.mode, self.log_file, self.requests, self.lock = mode, log_file, [], threading.Lock()

    def note(self, line):
        with self.lock:
            self.requests.append(line)
            if self.log_file:
                with open(self.log_file, "a", encoding="utf-8") as f:
                    f.write(line + "\n")


def serve(mode, port_file, log_file):
    if mode not in MODES:
        sys.exit(f"MODE: one of {', '.join(MODES)}")
    server = Server(mode, log_file)
    tmp = port_file + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(str(server.server_address[1]))
    os.replace(tmp, port_file)
    server.serve_forever()


def run(script, region):
    with open(script, encoding="utf-8") as f:
        src = f.read()
    for mode in MODES:
        server = Server(mode)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        env = {k: v for k, v in os.environ.items() if not k.startswith("AWS_") and not k.lower().endswith("_proxy")}
        env.update({"AWS_ACCESS_KEY_ID": "e2e-standin", "AWS_SECRET_ACCESS_KEY": "e2e-standin-secret",
                    "AWS_ENDPOINT_URL_BEDROCK": f"http://127.0.0.1:{server.server_address[1]}",
                    "AWS_CONFIG_FILE": "/dev/null", "AWS_SHARED_CREDENTIALS_FILE": "/dev/null",
                    "AWS_EC2_METADATA_DISABLED": "true", "LITELLM_LOCAL_MODEL_COST_MAP": "True", "HOME": "/tmp",
                    "NO_PROXY": "127.0.0.1,localhost", "no_proxy": "127.0.0.1,localhost"})
        try:
            p = subprocess.run([sys.executable, "-I", "-c", src, region], env=env, capture_output=True, text=True, timeout=120)
            rc, out = p.returncode, p.stdout
        except subprocess.TimeoutExpired:
            rc, out = "timeout", ""
        server.shutdown()
        server.server_close()
        print(json.dumps({"mode": mode, "rc": rc, "out": out[-200000:], "requests": server.requests}), flush=True)


# what each MODE must give: {row id: (how, guessed)}, the rows that must be missing, how many models were left out as
# having no profile, and the GetInferenceProfile calls in order, per region
HOME = {"e2e.ondemand-v1": ("on-demand", False)}
WEST = {"us-west-2/e2e.west-v1": ("on-demand", False)}
EXPECT = {
    "listed": ("ok", "ok", {**HOME, "us.e2e.confirm-v1": ("profile", False), "global.e2e.global-v1": ("profile", False),
                            **WEST, "us-west-2/us.e2e.westprof-v1": ("profile", False)},
               ("us.e2e.global-v1", "us.e2e.gone-v1", "global.e2e.gone-v1"), 1, {"us-east-1": [], "us-west-2": []}),
    "unlisted": ("denied", "denied", {**HOME, "us.e2e.confirm-v1": ("profile", False), "global.e2e.global-v1": ("profile", False),
                                      **WEST, "us-west-2/us.e2e.westprof-v1": ("profile", False)},
                 ("us.e2e.global-v1", "us.e2e.gone-v1", "global.e2e.gone-v1"), 1,
                 {"us-east-1": ["us.e2e.confirm-v1", "us.e2e.global-v1", "global.e2e.global-v1", "us.e2e.gone-v1",
                                "global.e2e.gone-v1"], "us-west-2": ["us.e2e.westprof-v1"]}),
    "sealed": ("denied", "denied", {**HOME, "us.e2e.confirm-v1": ("profile", True), "us.e2e.global-v1": ("profile", True),
                                    "us.e2e.gone-v1": ("profile", True), **WEST, "us-west-2/us.e2e.westprof-v1": ("profile", True)},
               ("global.e2e.global-v1", "global.e2e.gone-v1"), 0,
               {"us-east-1": ["us.e2e.confirm-v1"], "us-west-2": ["us.e2e.westprof-v1"]}),
}


def verdict(mode, run_):
    """(True, what was seen) or (False, what is wrong) for one MODE's run."""
    profiles_, apps, rows, missing, left, gets = EXPECT[mode]
    lines = [x for x in (run_.get("out") or "").splitlines() if x.startswith('{"provider":"bedrock",')]
    if run_.get("rc") != 0 or len(lines) != 1:
        return False, f"the script ended with {run_.get('rc')!r} and printed {len(lines)} result line(s)"
    out = json.loads(lines[0])
    bad = []
    for k, want in (("status", "ok"), ("profiles", profiles_), ("apps", apps)):
        if out.get(k) != want:
            bad.append(f"{k} {out.get(k)!r}, not {want!r} ({out.get('why', '')})")
    got = {m.get("id"): (m.get("how"), m.get("guessed")) for m in out.get("models") or []}
    for rid, want in rows.items():
        if got.get(rid) != want:
            bad.append(f"{rid}: {got.get(rid)!r}, not {want!r}")
    bad += [f"{rid} listed" for rid in missing if rid in got]
    extra = sorted(set(got) - set(rows))
    if extra:
        bad.append(f"rows not expected: {', '.join(extra)}")
    if (out.get("left_out") or {}).get("provisioned", 0) != left:
        bad.append(f"left out with no profile: {(out.get('left_out') or {}).get('provisioned', 0)}, not {left}")
    regions = out.get("regions") or {}
    if regions.get("us-west-2") != "ok" or regions.get("eu-west-1") != "off":
        bad.append(f"us-west-2 {regions.get('us-west-2')!r} and eu-west-1 {regions.get('eu-west-1')!r}, not 'ok' and 'off'")
    # (another region with no answer is said, not failed: the script reads the regions in 16 threads at once, and
    # what this check is about is in us-east-1 and us-west-2)
    late = sorted(r for r, s in regions.items() if s == "error")
    reqs = [r.split(" ", 2) for r in run_.get("requests") or []]
    if any(len(r) != 3 or r[1] != "GET" for r in reqs):
        bad.append("a request that is not a GET")
    for region, want in gets.items():
        asked = [unquote(r[2].split("?", 1)[0][len("/inference-profiles/"):]) for r in reqs
                 if len(r) == 3 and r[0] == region and r[2].startswith("/inference-profiles/")]
        if asked != want:
            bad.append(f"GetInferenceProfile in {region}: {asked}, not {want}")
    if bad:
        return False, "; ".join(bad)
    shown = ", ".join(f"{rid}{' (guessed)' if g else ''}" for rid, (how, g) in rows.items() if how == "profile")
    asked = sum(len(v) for v in gets.values())
    return True, (f"profiles {profiles_}: {shown}; {left} left out with no profile; {asked} GetInferenceProfile call(s); "
                  f"{len(regions)} regions, eu-west-1 off{'; no answer from ' + ', '.join(late) if late else ''}; "
                  f"{len(reqs)} requests, all GETs")


def check(runs_file):
    runs = {}
    with open(runs_file, encoding="utf-8") as f:
        for line in f:
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if isinstance(r, dict) and r.get("mode") in MODES:
                runs[r["mode"]] = r
    for mode in MODES:
        ok, what = verdict(mode, runs[mode]) if mode in runs else (False, "no run")
        print(f"{'PASS' if ok else 'FAIL'}\t{mode}\t{what}")


def main():
    a = sys.argv[1:]
    if len(a) == 4 and a[0] == "serve":
        serve(a[1], a[2], a[3])
    elif len(a) == 3 and a[0] == "run":
        run(a[1], a[2])
    elif len(a) == 2 and a[0] == "check":
        check(a[1])
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
