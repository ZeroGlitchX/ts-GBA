import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { scene } from "../tests/scene.mjs";

// Only the release check pins artifact digests. Development builds may change.
const { version, dependencies } = JSON.parse(await readFile("package.json", "utf8"));
const page = await readFile("dist/ts-GBA.html");
const fixture = await readFile("dist/Twin-Peaks.gba");
assert.deepEqual(page, await readFile("dist/app/index.html"), "Standalone copies differ");
assert.deepEqual(fixture, scene(), "The generated cartridge differs from its source");
const html = page.toString("utf8");
for (const notice of [
    `<meta name="generator" content="ts-GBA ${version}">`,
    `fast-sha256 ${dependencies["fast-sha256"]}`,
    (await readFile("assets/press-start-2p-LICENSE.txt", "utf8")).trim(),
    (await readFile("node_modules/fast-sha256/LICENSE", "utf8")).trim()
]) assert.ok(html.includes(notice), "Missing version or dependency notice");
assert.ok(html.includes("data:font/woff2;base64,") && html.includes("data:image/webp;base64," + await readFile("assets/standby.webp", "base64")));
assert.doesNotMatch(html, /Try demo|TWIN PEAKS|sourceMappingURL=|file:\/\//i);

if (existsSync(".git")) {
    // Include pending source additions while preparing the candidate. A
    // tracked file remains visible here even if a later ignore rule hides it.
    const paths = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        {encoding: "utf8"}).split("\0").filter(Boolean);
    const allowed = /^(?:\.gitignore|LICENSE|README\.md|index\.html|styles\.css|(?:tsconfig|package|package-lock)\.json|src\/[\w-]+\.ts|(?:tests|scripts)\/[\w.-]+\.mjs|docs\/[\w.-]+\.(?:md|jpg|png)|assets\/(?:shells\/)?[\w.-]+\.(?:svg|png|webp|jpg|txt|woff2|md|css))$/;
    const review = paths.filter(path => !allowed.test(path));
    assert.deepEqual(review, [], "Review unexpected release paths for private media or build output");
    console.log("Reviewed", paths.length, "source paths");
}

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const checksums = `${digest(page)}  ts-GBA.html\n${digest(fixture)}  Twin-Peaks.gba\n`;
console.log("ts-GBA", version, page.length, "bytes\n" + checksums);
const notes = await readFile("docs/RELEASE.md", "utf8");
assert.ok(notes.includes("v" + version) && notes.includes(checksums.trim()), "Release notes or hashes differ");
await writeFile("dist/SHA256SUMS", checksums);
