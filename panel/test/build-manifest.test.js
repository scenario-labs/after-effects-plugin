"use strict";
// The host range of CSXS/manifest.xml (First-run reader, round 4, finding 8): After Effects 27.0 to 27.9, so the panel
// does not show in a later After Effects (a Beta) where the bridge was never installed. build.py --check reads the
// manifest; it is run here on a small copy of the panel in a temporary folder.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const PANEL = path.join(__dirname, "..");
const ROOT = path.join(PANEL, "..");
const MANIFEST = fs.readFileSync(path.join(PANEL, "CSXS", "manifest.xml"), "utf8");

// build.py --check on a panel holding build.py, its shared copies and the given manifest text.
function checkWith(manifest) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scn-build-manifest-"));
  const panel = path.join(root, "panel");
  fs.mkdirSync(path.join(root, "shared"), { recursive: true });
  fs.mkdirSync(path.join(panel, "shared"), { recursive: true });
  fs.mkdirSync(path.join(panel, "CSXS"), { recursive: true });
  fs.copyFileSync(path.join(PANEL, "build.py"), path.join(panel, "build.py"));
  for (const name of ["models.json", "scenario-api.json"]) {
    fs.copyFileSync(path.join(ROOT, "shared", name), path.join(root, "shared", name));
    fs.copyFileSync(path.join(ROOT, "shared", name), path.join(panel, "shared", name));
  }
  fs.copyFileSync(path.join(PANEL, "shared", "version.json"), path.join(panel, "shared", "version.json"));
  fs.writeFileSync(path.join(panel, "CSXS", "manifest.xml"), manifest);
  const r = spawnSync("python3", [path.join(panel, "build.py"), "--check"], { encoding: "utf8" });
  return { code: r.status, err: r.stderr };
}

test("the manifest names one host, After Effects 27.0 to 27.9", () => {
  const hosts = [...MANIFEST.matchAll(/<Host\s+Name="([^"]+)"\s+Version="([^"]+)"\s*\/>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(hosts, [["AEFT", "[27.0,27.9]"]]);
  assert.equal(checkWith(MANIFEST).code, 0, "the shipped manifest passes build.py --check");
});

test("build.py --check refuses a manifest that opens the panel in later versions of After Effects", () => {
  const wide = MANIFEST.replace('Version="[27.0,27.9]"', 'Version="[27.0,99.9]"');
  assert.notEqual(wide, MANIFEST);
  const r = checkWith(wide);
  assert.equal(r.code, 1);
  assert.match(r.err, /the one host is After Effects 27\.0 to 27\.9/);
});
