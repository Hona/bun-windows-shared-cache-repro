import { spawn } from "node:child_process"
import { access, mkdir, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { performance } from "node:perf_hooks"

const managerArg = process.argv[2] ?? "all"
const rounds = Number(process.argv[3] ?? 5)
const workers = Number(process.argv[4] ?? 8)
const fixture = process.argv[5] ?? "generic"
const managers = managerArg === "all" ? ["bun", "npm", "pnpm"] : [managerArg]
const root = path.join(import.meta.dirname, "work")

if (!Number.isInteger(rounds) || rounds < 1) throw new Error(`Invalid rounds: ${rounds}`)
if (!Number.isInteger(workers) || workers < 2) throw new Error(`Invalid workers: ${workers}`)
if (!managers.every((item) => ["bun", "npm", "pnpm", "pnpm-corepack"].includes(item))) {
  throw new Error(`Invalid manager: ${managerArg}`)
}

const dependencies =
  fixture === "original"
    ? { "@opencode-ai/plugin": "1.2.25" }
    : fixture === "generic"
      ? { express: "5.1.0", lodash: "4.17.21", zod: "4.1.8" }
      : undefined

if (!dependencies) throw new Error(`Invalid fixture: ${fixture}`)

const manifest = JSON.stringify(
  {
    name: "parallel-install-repro",
    private: true,
    dependencies,
  },
  null,
  2,
)

const launch = (manager, args) => {
  const command = manager === "pnpm-corepack" ? ["corepack", "pnpm", ...args] : [manager, ...args]
  if (process.platform !== "win32" || manager === "bun") return { executable: command[0], args: command.slice(1) }
  return {
    executable: process.env.ComSpec ?? "cmd.exe",
    args: ["/d", "/s", "/c", ...command],
  }
}

const command = (manager, cache) => {
  if (manager === "bun") {
    return {
      args: ["install", "--no-cache", "--ignore-scripts", "--no-progress", "--no-summary"],
      env: { BUN_INSTALL_CACHE_DIR: cache },
    }
  }
  if (manager === "npm") {
    return {
      args: [
        "install",
        "--cache",
        cache,
        "--prefer-online",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--loglevel=error",
      ],
      env: {},
    }
  }
  const args = [
    "install",
    "--store-dir",
    cache,
    "--ignore-scripts",
    "--no-frozen-lockfile",
    "--reporter=silent",
  ]
  return {
    args,
    env: {},
  }
}

const run = (manager, cwd, cache) =>
  new Promise((resolve) => {
    const spec = command(manager, cache)
    const launchSpec = launch(manager, spec.args)
    const started = performance.now()
    const child = spawn(launchSpec.executable, launchSpec.args, {
      cwd,
      env: { ...process.env, ...spec.env },
      windowsHide: true,
    })
    const stdout = []
    const stderr = []
    child.stdout.on("data", (chunk) => stdout.push(chunk))
    child.stderr.on("data", (chunk) => stderr.push(chunk))
    child.on("error", (error) =>
      resolve({ code: null, error: error.message, stdout: "", stderr: "", ms: performance.now() - started }),
    )
    child.on("close", (code) =>
      resolve({
        code,
        stdout: Buffer.concat(stdout).toString(),
        stderr: Buffer.concat(stderr).toString(),
        ms: performance.now() - started,
      }),
    )
  })

const verify = async (dir) => {
  const dependency = fixture === "original" ? path.join("@opencode-ai", "plugin") : "zod"
  await access(path.join(dir, "node_modules", dependency, "package.json"))
}

await rm(root, { recursive: true, force: true })
await mkdir(root, { recursive: true })

const summary = []
for (const manager of managers) {
  const managerRoot = path.join(root, manager)
  let failures = 0
  let installs = 0
  let elapsed = 0

  for (let round = 1; round <= rounds; round++) {
    const roundRoot = path.join(managerRoot, `round-${round}`)
    const cache = path.join(roundRoot, "shared-cache")
    const projects = Array.from({ length: workers }, (_, index) => path.join(roundRoot, `project-${index}`))
    await Promise.all(projects.map((dir) => mkdir(dir, { recursive: true }).then(() => writeFile(path.join(dir, "package.json"), manifest))))

    const results = await Promise.all(projects.map((dir) => run(manager, dir, cache)))
    const checked = await Promise.all(
      results.map(async (result, index) => {
        if (result.code !== 0) return { ...result, valid: false }
        try {
          await verify(projects[index])
          return { ...result, valid: true }
        } catch (error) {
          return { ...result, valid: false, error: `verification failed: ${error.message}` }
        }
      }),
    )
    const failed = checked.filter((item) => !item.valid)
    failures += failed.length
    installs += checked.length
    elapsed += Math.max(...checked.map((item) => item.ms))
    console.log(`${manager} round ${round}/${rounds}: ${checked.length - failed.length}/${checked.length} passed`)

    if (failed.length > 0) {
      await writeFile(path.join(roundRoot, "failures.json"), JSON.stringify(failed, null, 2))
      failed.forEach((item, index) => {
        console.error(`${manager} round ${round} failure ${index + 1}: code=${item.code} ${item.error ?? ""}`)
        console.error((item.stderr || item.stdout).trim())
      })
    }
  }

  summary.push({ manager, fixture, rounds, workers, installs, failures, elapsedMs: Math.round(elapsed) })
}

console.log(JSON.stringify(summary, null, 2))
await writeFile(path.join(root, "summary.json"), JSON.stringify(summary, null, 2))
process.exitCode = summary.some((item) => item.failures > 0) ? 1 : 0
