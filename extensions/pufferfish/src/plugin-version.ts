import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

type PackageLike = {
  version?: unknown;
};

let cachedVersion: string | null = null;

export function getPluginVersion(): string {
  if (cachedVersion) {
    return cachedVersion;
  }

  try {
    const here = fileURLToPath(import.meta.url);
    const packageJsonPath = path.resolve(path.dirname(here), "../package.json");
    const raw = readFileSync(packageJsonPath, "utf8");
    const pkg = JSON.parse(raw) as PackageLike;
    const version = typeof pkg.version === "string" ? pkg.version.trim() : "";
    cachedVersion = version || "0.0.0";
    return cachedVersion;
  } catch {
    cachedVersion = "0.0.0";
    return cachedVersion;
  }
}
