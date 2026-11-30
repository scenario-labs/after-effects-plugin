"use strict";
// The handbook builder (tools/handbook): it reads every doc section it names,
// resolves every link and picture, and keeps the public-content rules.
// The PDF step needs Chrome and is left to `node tools/handbook/build.js`.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const md = require("../../tools/handbook/markdown.js");
const { build, CHAPTERS } = require("../../tools/handbook/build.js");
const EM_DASH = new RegExp(String.fromCharCode(0x2014));

test("the Markdown reader handles the subset the docs use", () => {
  const t = md.parse("# T\n\n1. **One**\n\n   <img src=\"a.png\" alt=\"A\">\n\n2. Two\n   lazy\n\n| A | B |\n|---|---|\n| `x\\|y` | z |\n\n> **Note.** text\n>\n> ```sh\n> run\n> ```\n");
  assert.equal(t[0].type, "heading");
  assert.equal(t[1].type, "list");
  assert.equal(t[1].items.length, 2);
  assert.equal(t[1].items[0].length, 2);
  assert.equal(t[1].items[1][0].text, "Two\nlazy");
  assert.equal(t[2].type, "table");
  assert.deepEqual(t[2].rows[0], ["`x|y`", "z"]);
  assert.equal(t[3].type, "quote");
  assert.equal(t[3].children[1].type, "code");
  assert.equal(md.slug("What the panel does to your project"), "what-the-panel-does-to-your-project");
  assert.equal(md.slug("`scenario_status`"), "scenario_status");
});

test("the handbook builds from the docs with every link and picture resolved", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "handbook-test-"));
  const r = build({ out, pdf: false });
  assert.deepEqual(r.problems, []);
  const html = fs.readFileSync(path.join(out, "index.html"), "utf8");
  for (const c of CHAPTERS) assert.ok(html.includes(`<h2 id="${c.id}">`), `chapter ${c.id}`);
  // The site at the root holds the domain; the handbook is published under it.
  assert.ok(!fs.existsSync(path.join(out, "CNAME")), "no CNAME");
  // Built without the PDF, no page links to or names it.
  assert.ok(!html.includes(".pdf"), "no PDF link without the PDF");
  // Every picture the docs show is copied next to the page.
  for (const m of html.matchAll(/<img src="(media\/[^"]+)"/g)) assert.ok(fs.existsSync(path.join(out, m[1])), m[1]);
  // The single file embeds its pictures and links nothing relative.
  const single = fs.readFileSync(path.join(out, `scenario-after-effects-handbook-${r.version}.html`), "utf8");
  assert.ok(!/<img src="(?!data:)/.test(single));
  assert.ok(!/href="(?!#|https:|mailto:)/.test(single));
  // The claim labels keep their marking; the claim ids, which the docs carry
  // for docs/CLAIMS.md, are left out.
  assert.ok(/class="claim claim-live">verified live/i.test(html));
  assert.ok(/class="claim claim-none">not tested/i.test(html));
  const text = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, " ");
  assert.doesNotMatch(text, /\[C\d+|&lt;!--/);
  assert.ok(!EM_DASH.test(html));
  // Every handbook section the main page links to is there.
  const site = fs.readFileSync(path.join(__dirname, "..", "..", "site", "index.html"), "utf8");
  const wanted = [...new Set([...site.matchAll(/href="handbook\/#([^"]+)"/g)].map((m) => m[1]))];
  assert.ok(wanted.length >= 5);
  for (const id of wanted) assert.ok(html.includes(` id="${id}"`), `handbook/#${id}`);
});

test("the claim ids leave the docs, and nothing else does", () => {
  const { stripClaims } = require("../../tools/handbook/build.js");
  assert.equal(stripClaims("One fact [C12]. Two [C3, C40] and [C5] [C6].\nText. <!-- C1, C2 -->"), "One fact. Two and.\nText.");
  assert.equal(stripClaims("A [link](x.md) and [C] and `[C12]` in code"), "A [link](x.md) and [C] and `[C12]` in code");
});

test("the handbook links to the given ref and checks those links in the given tree", () => {
  // HANDBOOK_GITHUB_REF names the ref the links open. .github/workflows/pages.yml
  // builds a release's docs on main's checkout, so HANDBOOK_TREE names the
  // release's commit, where each linked file must be, and HANDBOOK_COMMIT its
  // short id. .github/workflows/release-please.yml sets only the ref: its tag
  // does not exist while the release is a draft, and the checkout is the
  // release commit.
  const { spawnSync } = require("node:child_process");
  const root = path.resolve(__dirname, "..", "..");
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
  const run = (ref, tree) => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "handbook-ref-"));
    const code = `const r = require(${JSON.stringify(path.join(root, "tools/handbook/build.js"))}).build({ out: ${JSON.stringify(out)}, pdf: false }); process.stdout.write(JSON.stringify(r));`;
    const p = spawnSync(process.execPath, ["-e", code], { encoding: "utf8", env: { ...process.env, HANDBOOK_GITHUB_REF: ref, HANDBOOK_TREE: tree || "", HANDBOOK_COMMIT: "abc1234" } });
    assert.equal(p.status, 0, p.stderr);
    const r = JSON.parse(p.stdout);
    const html = r.problems.length ? "" : fs.readFileSync(path.join(out, "index.html"), "utf8");
    fs.rmSync(out, { recursive: true, force: true });
    return { r, html };
  };
  const ok = run("after-effects-plugin-v9.9.9", head);
  assert.deepEqual(ok.r.problems, []);
  assert.ok(ok.html.includes("/blob/after-effects-plugin-v9.9.9/"), "links open the given ref");
  assert.match(ok.html, /<code>abc1234<\/code>/);
  // A release, not a development package: the cover and the header say the version only.
  assert.doesNotMatch(ok.html, /, development build<|title="Development build"/);
  assert.match(ok.html, /href="https:\/\/after-effects\.scenario\.com\/download\/latest"/);
  // The release workflow: a tag that does not exist yet, no tree.
  assert.deepEqual(run("after-effects-plugin-v9.9.9").r.problems, []);
  // Git's empty tree holds none of the linked files.
  const empty = run("after-effects-plugin-v9.9.9", "4b825dc642cb6eb9a060e54bf8d69288fbee4904");
  assert.ok(empty.r.problems.some((p) => / in 4b825dc642cb6eb9a060e54bf8d69288fbee4904$/.test(p)), empty.r.problems.join("\n"));
  // The page check reads the same tree, not main's checkout: a file the release
  // holds and main has since removed must not stop the publish.
  assert.ok(empty.r.problems.some((p) => /GitHub link to a file not in the repository at 4b825dc642cb6eb9a060e54bf8d69288fbee4904: /.test(p)), empty.r.problems.join("\n"));
});
