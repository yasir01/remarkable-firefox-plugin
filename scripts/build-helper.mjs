// Builds rmclip-helper for Windows and macOS into dist/helper (needs Go 1.22+ on PATH).
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist", "helper");
mkdirSync(out, { recursive: true });
const targets = [["windows", "amd64", ".exe"], ["windows", "arm64", ".exe"], ["darwin", "arm64", ""], ["darwin", "amd64", ""]];
for (const [os, arch, ext] of targets) {
  const file = join(out, `rmclip-helper-${os}-${arch}${ext}`);
  execFileSync("go", ["build", "-trimpath", "-ldflags=-s -w", "-o", file, "."], {
    cwd: join(root, "helper"),
    env: { ...process.env, GOOS: os, GOARCH: arch, CGO_ENABLED: "0" },
    stdio: "inherit",
  });
  console.log(`built ${file}`);
}
