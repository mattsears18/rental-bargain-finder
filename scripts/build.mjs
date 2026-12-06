import * as esbuild from "esbuild";
import { cp, mkdir, rm } from "fs/promises";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "packaged");

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

await esbuild.build({
  entryPoints: {
    background: join(root, "src/background/sw.ts"),
    content: join(root, "src/content/index.ts"),
    hook: join(root, "src/content/hook.ts"),
    panel: join(root, "src/panel/panel.ts"),
  },
  outdir: out,
  bundle: true,
  format: "esm",
  target: "es2022",
  sourcemap: true,
  logLevel: "info",
  // Chrome extension pages and the worker can all import the same modules.
  splitting: false,
  define: { "process.env.NODE_ENV": '"production"' },
});

async function copy(src, dest) {
  await mkdir(dirname(dest), { recursive: true });
  await cp(src, dest, { recursive: true });
}

await copy(join(root, "src/manifest.json"), join(out, "manifest.json"));
await copy(join(root, "src/panel/panel.html"), join(out, "panel.html"));
await copy(join(root, "src/panel/panel.css"), join(out, "panel.css"));
await copy(join(root, "src/content/badges.css"), join(out, "badges.css"));
await copy(join(root, "src/icons"), join(out, "icons"));
await copy(join(root, "src/vendor/leaflet"), join(out, "vendor/leaflet"));
await copy(join(root, "src/data"), join(out, "data"));
console.log("built", out);
const zip = join(root, "bargain-finder.zip");
const { default: { execFileSync } } = await import("node:child_process");
// Python's zipfile is available even when the zip CLI is not.
execFileSync("python3", ["-c",
  "import pathlib,zipfile,sys; root=pathlib.Path(sys.argv[1]); zpath=pathlib.Path(sys.argv[2]); zf=zipfile.ZipFile(zpath,'w',zipfile.ZIP_DEFLATED);\n" +
  "[zf.write(p, p.relative_to(root)) for p in root.rglob('*') if p.is_file()]; zf.close()",
  out, zip]);
console.log("zip", zip);

