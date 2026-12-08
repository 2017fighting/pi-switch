import { createHash } from "node:crypto"
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { join, relative, resolve } from "node:path"

const ROOT = resolve(import.meta.dir, "..")
const OUT_DIR = join(ROOT, "dist", "release")

interface ReleaseArgs {
  target?: string
  archive?: string
}

function parseArgs(argv: string[]): ReleaseArgs {
  const args: ReleaseArgs = {}
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === "--target") {
      args.target = argv[++i]
      if (!args.target) throw new Error("--target needs a value")
    } else if (flag === "--archive") {
      args.archive = argv[++i]
      if (!args.archive) throw new Error("--archive needs a value")
    } else {
      throw new Error(`unknown flag: ${flag}`)
    }
  }
  return args
}

function run(cmd: string[], cwd = ROOT): void {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" })
  if (result.exitCode !== 0) {
    throw new Error(`command failed (${result.exitCode}): ${cmd.join(" ")}`)
  }
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await listFiles(full)))
    } else if (entry.isFile()) {
      files.push(full)
    }
  }
  return files.sort()
}

async function sha256(filePath: string): Promise<string> {
  const bytes = await readFile(filePath)
  return createHash("sha256").update(bytes).digest("hex")
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const rootPkg = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as { version?: string }
  const version = rootPkg.version ?? "0.1.0"

  await rm(OUT_DIR, { recursive: true, force: true })
  await mkdir(OUT_DIR, { recursive: true })

  // 1. Build web SPA + workspace bundles.
  run(["bun", "run", "build"])

  // 2. Compile single-file server binary with the web build embedded.
  const binaryName = args.target?.includes("windows") ? "piswitch.exe" : "piswitch"
  const compileCmd = [
    "bun",
    "build",
    "packages/server/src/index.ts",
    "--compile",
    `--target=${args.target ?? "bun"}`,
    "--asset",
    "packages/web/dist",
    "--outfile",
    join(OUT_DIR, binaryName),
  ]
  run(compileCmd)

  // 3. Package standalone PiSwitch extension (no workspace:* runtime dependencies).
  const extDir = join(OUT_DIR, "extension")
  await mkdir(extDir, { recursive: true })
  run([
    "bun",
    "build",
    "packages/extension/src/index.ts",
    "--target=bun",
    "--external",
    "@earendil-works/pi-coding-agent",
    "--outdir",
    extDir,
  ])
  await writeFile(
    join(extDir, "package.json"),
    `${JSON.stringify(
      {
        name: "piswitch-extension",
        version,
        description: "PiSwitch extension for pi: mirrors sessions to a PiSwitch server.",
        type: "module",
        pi: { extensions: ["./index.js"] },
      },
      null,
      2,
    )}\n`,
  )

  // 4. Package standalone ask-user-question plugin (bundled SDK + config, locales alongside).
  const questionDir = join(OUT_DIR, "ask-user-question")
  await mkdir(questionDir, { recursive: true })
  run([
    "bun",
    "build",
    "packages/ask-user-question/index.ts",
    "--target=bun",
    "--external",
    "@earendil-works/pi-coding-agent",
    "--external",
    "@earendil-works/pi-tui",
    "--external",
    "@juicesharp/rpiv-i18n",
    "--external",
    "@juicesharp/rpiv-i18n/loader",
    "--outdir",
    questionDir,
  ])
  await cp(join(ROOT, "packages", "ask-user-question", "locales"), join(questionDir, "locales"), {
    recursive: true,
  })
  await writeFile(
    join(questionDir, "package.json"),
    `${JSON.stringify(
      {
        name: "piswitch-ask-user-question",
        version,
        description: "PiSwitch fork of rpiv-ask-user-question: answerable in terminal or web.",
        type: "module",
        license: "MIT",
        pi: { extensions: ["./index.js"] },
      },
      null,
      2,
    )}\n`,
  )

  await cp(join(ROOT, "README.md"), join(OUT_DIR, "README.md"))

  // 5. Write SHA256SUMS for every shipped file.
  const files = await listFiles(OUT_DIR)
  const sums: string[] = []
  for (const file of files) {
    sums.push(`${await sha256(file)}  ${relative(OUT_DIR, file)}`)
  }
  await writeFile(join(OUT_DIR, "SHA256SUMS"), `${sums.join("\n")}\n`)

  if (args.archive) {
    const archivePath = resolve(ROOT, args.archive)
    await mkdir(resolve(archivePath, ".."), { recursive: true })
    run(["tar", "-czf", archivePath, "-C", OUT_DIR, "."])
    const info = await stat(archivePath)
    console.log(`Release archive: ${archivePath} (${info.size} bytes)`)
  } else {
    console.log(`Release bundle ready in ${OUT_DIR}`)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
