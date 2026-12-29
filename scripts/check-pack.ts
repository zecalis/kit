// Packs every package the way npm gets it, installs the tarballs in an empty
// project, and imports them in Node and Bun. Catches what the source tests
// cannot: a missing dist, a bad exports map, a dependency nobody declared.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const out = mkdtempSync(join(tmpdir(), "kit-pack-"));

const run = (cwd: string, ...argv: string[]) => {
  const r = Bun.spawnSync(argv, { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0)
    throw new Error(`${argv.join(" ")}\n${r.stdout}${r.stderr}`);
};

try {
  const names = readdirSync(join(root, "packages")).map((dir) => {
    const cwd = join(root, "packages", dir);
    run(cwd, "bun", "pm", "pack", "--destination", out);
    return JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"))
      .name as string;
  });
  const tarballs = readdirSync(out).filter((f) => f.endsWith(".tgz"));
  if (tarballs.length !== names.length)
    throw new Error(`${names.length} packages, ${tarballs.length} tarballs`);

  await Bun.write(join(out, "package.json"), '{"type":"module"}');
  run(out, "bun", "add", ...tarballs.map((f) => `./${f}`));
  await Bun.write(
    join(out, "use.mjs"),
    `for (const name of ${JSON.stringify(names)}) {
      const found = Object.keys(await import(name));
      if (!found.length) throw new Error(name + " exports nothing");
    }`,
  );
  run(out, "node", "use.mjs");
  run(out, "bun", "use.mjs");
  console.log(`check:pack: ${names.join(", ")} install and import`);
} finally {
  rmSync(out, { recursive: true, force: true });
}
