"use strict";
// Fills the page of after-effects.scenario.com with the release it describes,
// as photoshop-plugin does: site/index.html says {{version}} where it names
// the build and {{ref}} in its links to the repository, and
// .github/workflows/pages.yml stamps them with the newest published release
// (its version and tag) when it publishes. The repository spells no version
// in the page, so a release never leaves it naming the one before.
//
// The page also keeps its release switch, <html data-released="false">, which
// hides the download and the version (AGENTS.md). Stamped with a release tag,
// the switch turns on; stamped with main, before the first release, it stays
// off, so the page never offers a download that does not exist.
//
//   node tools/release/stamp-site.js <page.html> <version> <ref>

const fs = require("node:fs");

const VERSION = /^\d+\.\d+\.\d+$/;
const REF = /^(main|after-effects-plugin-v\d+\.\d+\.\d+)$/;
const SWITCH = /<html\b([^>]*?)\sdata-released="false"/;

function stamp(html, version, ref) {
  if (!VERSION.test(version)) throw new Error(`Not a release version: ${JSON.stringify(version)}`);
  if (!REF.test(ref)) throw new Error(`Not main or a release tag: ${JSON.stringify(ref)}`);
  if (ref !== "main" && ref !== `after-effects-plugin-v${version}`) throw new Error(`${ref} is not the tag of ${version}`);
  if (!html.includes("{{version}}")) throw new Error("The page has no {{version}} to fill");
  if (!SWITCH.test(html)) throw new Error('The page has no <html data-released="false"> to set');
  let out = html.replace(/\{\{version\}\}/g, version).replace(/\{\{ref\}\}/g, ref);
  if (ref !== "main") out = out.replace(SWITCH, '<html$1 data-released="true"');
  const left = /\{\{\s*[\w.-]+\s*\}\}/.exec(out);
  if (left) throw new Error(`The page keeps ${left[0]}`);
  return out;
}

if (require.main === module) {
  const [file, version, ref] = process.argv.slice(2);
  if (!file || !version || !ref) {
    process.stderr.write("usage: node tools/release/stamp-site.js <page.html> <version> <ref>\n");
    process.exit(2);
  }
  try {
    fs.writeFileSync(file, stamp(fs.readFileSync(file, "utf8"), version, ref));
  } catch (e) {
    process.stderr.write(`stamp-site: ${e.message}\n`);
    process.exit(1);
  }
}

module.exports = { stamp };
