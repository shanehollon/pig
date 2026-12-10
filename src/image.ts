import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildAssets,
  getImageObjectDirectory,
  importImageFromDirectory,
  listImageRefs,
  resolveImageSelector,
  setImageRef,
  VM,
  type BuildConfig,
  type ResolvedImage,
} from "@earendil-works/gondolin";
import { hostArchitecture, imageSelector, ociPlatform } from "./paths.js";
import { detectHostPiVersion, hostPiVersion, imagePiVersion, validatePiVersion } from "./pi-version.js";
import { run } from "./process.js";
import type { Architecture, PigPaths } from "./types.js";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function imageSourceDir(): string {
  return path.join(PACKAGE_ROOT, "images", "jvm");
}

function readBuildConfig(architecture: Architecture, ociImage: string): BuildConfig {
  const filePath = path.join(imageSourceDir(), "gondolin.json");
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as BuildConfig;
  return {
    ...parsed,
    arch: architecture,
    oci: {
      image: ociImage,
      runtime: "docker",
      platform: ociPlatform(architecture),
      pullPolicy: "never",
    },
  };
}

function sourceFingerprint(architecture: Architecture, dockerfile: string, piVersion: string | undefined): string {
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(dockerfile));
  hash.update(fs.readFileSync(path.join(imageSourceDir(), "gondolin.json")));
  hash.update(architecture);
  if (piVersion) hash.update(piVersion);
  return hash.digest("hex").slice(0, 12);
}

export interface ImageBuildOptions {
  reference?: string;
  dockerfile?: string;
  context?: string;
  piVersion?: string;
}

function metadataPath(paths: PigPaths, buildId: string): string {
  const identity = createHash("sha256").update(buildId).digest("hex").slice(0, 16);
  return path.join(paths.home, "metadata", `image-${hostArchitecture()}-${identity}.json`);
}

export function readImageBuildOptions(
  paths: PigPaths,
  reference: string,
  buildId: string | undefined,
): ImageBuildOptions | undefined {
  if (!buildId) return undefined;
  for (const file of [metadataPath(paths, buildId), path.join(paths.home, "metadata", `image-${hostArchitecture()}.json`)]) {
    try {
      const metadata = JSON.parse(fs.readFileSync(file, "utf8"));
      if (metadata.buildId !== buildId || typeof metadata.dockerfile !== "string" || typeof metadata.context !== "string") continue;
      if (!fs.existsSync(metadata.dockerfile) || !fs.statSync(metadata.dockerfile).isFile()) continue;
      if (!fs.existsSync(metadata.context) || !fs.statSync(metadata.context).isDirectory()) continue;
      return { reference, dockerfile: metadata.dockerfile, context: metadata.context };
    } catch {
      // Old or imported images may not have locally available build sources.
    }
  }
  return undefined;
}

export interface ImageBuildResult {
  reference: string;
  buildId: string;
  architecture: Architecture;
  assetDir: string;
}

export async function buildJvmImage(
  paths: PigPaths,
  options: ImageBuildOptions = {},
): Promise<ImageBuildResult> {
  const architecture = hostArchitecture();
  const contextDir = path.resolve(
    options.context ?? (options.dockerfile ? path.dirname(options.dockerfile) : imageSourceDir()),
  );
  const dockerfile = path.resolve(
    options.dockerfile ?? (options.context ? path.join(contextDir, "Dockerfile") : path.join(imageSourceDir(), "Dockerfile")),
  );
  const reference = options.reference ?? "pig-jvm:latest";
  const piVersion = options.piVersion === "host"
    ? hostPiVersion()
    : options.piVersion === undefined ? detectHostPiVersion() : validatePiVersion(options.piVersion);
  if (options.piVersion === "host" && !piVersion) throw new Error("Pi is not installed on the host. Use --pi-version VERSION instead.");
  if (!fs.existsSync(dockerfile)) throw new Error(`Dockerfile does not exist: ${dockerfile}`);
  if (!fs.statSync(dockerfile).isFile()) throw new Error(`Dockerfile is not a file: ${dockerfile}`);
  if (!fs.existsSync(contextDir) || !fs.statSync(contextDir).isDirectory()) {
    throw new Error(`Docker build context is not a directory: ${contextDir}`);
  }
  const fingerprint = sourceFingerprint(architecture, dockerfile, piVersion);
  const ociImage = `pig-jvm-rootfs:${architecture}-${fingerprint}`;
  fs.mkdirSync(paths.tmpDir, { recursive: true });
  fs.mkdirSync(paths.imagesDir, { recursive: true });
  const buildDir = fs.mkdtempSync(path.join(paths.tmpDir, "image-build-"));
  const assetsDir = path.join(buildDir, "assets");
  fs.mkdirSync(assetsDir, { recursive: true });

  try {
    process.stderr.write(`[pig] Building OCI rootfs ${ociImage}\n`);
    await run("docker", [
      "build",
      "--platform",
      ociPlatform(architecture),
      "--tag",
      ociImage,
      "--file",
      dockerfile,
      ...(piVersion ? ["--build-arg", `PI_VERSION=${piVersion}`] : []),
      contextDir,
    ]);

    process.stderr.write("[pig] Building Gondolin guest assets\n");
    await buildAssets(readBuildConfig(architecture, ociImage), {
      outputDir: assetsDir,
      configDir: imageSourceDir(),
      verbose: true,
    });

    const imported = importImageFromDirectory(assetsDir);
    if (options.piVersion && piVersion) {
      const candidate = await VM.create({
        sandbox: { imagePath: path.resolve(imported.assetDir), console: "none", netEnabled: false },
        vfs: null,
        memory: "3G",
        env: { PATH: "/usr/local/bin:/usr/bin:/bin" },
      });
      try {
        const actual = await imagePiVersion(candidate);
        if (actual !== piVersion) {
          throw new Error(`Built image has Pi ${actual}, expected ${piVersion}. Check that its Dockerfile uses ARG PI_VERSION.`);
        }
      } finally {
        await candidate.close();
      }
    }

    const metadataDir = path.join(paths.home, "metadata");
    fs.mkdirSync(metadataDir, { recursive: true });
    const metadata = `${JSON.stringify({
      reference,
      buildId: imported.buildId,
      architecture,
      sourceFingerprint: fingerprint,
      dockerfile,
      context: contextDir,
      piVersion: piVersion ?? null,
      createdAt: new Date().toISOString(),
    }, null, 2)}\n`;
    fs.writeFileSync(path.join(metadataDir, `image-${architecture}.json`), metadata);
    fs.writeFileSync(metadataPath(paths, imported.buildId), metadata);
    setImageRef(reference, imported.buildId, architecture);

    return {
      reference,
      buildId: imported.buildId,
      architecture,
      assetDir: imported.assetDir,
    };
  } finally {
    fs.rmSync(buildDir, { recursive: true, force: true });
  }
}

export function resolvePigImage(reference: string): ResolvedImage | undefined {
  let selector = imageSelector(reference);
  try {
    const arch = hostArchitecture();
    if (path.isAbsolute(selector)) return resolveImageSelector(selector, arch);

    // Gondolin's general resolver tries the current directory first, even for tags.
    let source: ResolvedImage["source"] = "build-id";
    let objectDir: string;
    try {
      objectDir = getImageObjectDirectory(selector);
    } catch {
      // The store accepts only build IDs here. Look up named references separately.
      if (!selector.includes(":")) selector += ":latest";
      const ref = listImageRefs().find((entry) => entry.reference === selector);
      if (!ref) return undefined;
      const buildId = ref.targets[arch] ?? Object.values(ref.targets)[0];
      if (!buildId) return undefined;
      objectDir = getImageObjectDirectory(buildId);
      source = "ref";
    }
    const image = resolveImageSelector(path.resolve(objectDir), arch);
    return { ...image, selector, source };
  } catch {
    return undefined;
  }
}
