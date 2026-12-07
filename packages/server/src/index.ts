import { startServer } from "./server"

interface CliOptions {
  hostname: string
  port: number
  allowOrigins: string[]
  staleAfterMs?: number
  goneAfterMs?: number
  webDistDir?: string
  logLevel: "silent" | "info" | "debug" | "trace"
}

function parseNumber(flag: string, value: string | undefined): number {
  if (value === undefined) throw new Error(`${flag} needs a value`)
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`${flag} must be a non-negative integer`)
  return parsed
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    hostname: "127.0.0.1",
    port: 7777,
    allowOrigins: [],
    logLevel: "info",
  }

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    switch (flag) {
      case "--host":
        options.hostname = argv[++index] ?? options.hostname
        break
      case "--port":
        options.port = parseNumber("--port", argv[++index])
        break
      case "--allow-origin":
        options.allowOrigins.push(argv[++index] ?? "")
        break
      case "--stale-after-ms":
        options.staleAfterMs = parseNumber("--stale-after-ms", argv[++index])
        break
      case "--gone-after-ms":
        options.goneAfterMs = parseNumber("--gone-after-ms", argv[++index])
        break
      case "--web-dist":
        options.webDistDir = argv[++index]
        break
      case "--log-level": {
        const level = argv[++index]
        if (level !== "silent" && level !== "info" && level !== "debug" && level !== "trace") {
          throw new Error("--log-level must be silent, info, debug or trace")
        }
        options.logLevel = level
        break
      }
      case "--help":
        console.log(
          [
            "Usage: bun run start [options]",
            "",
            "  --host <host>             bind address (default 127.0.0.1)",
            "  --port <port>             port (default 7777)",
            "  --allow-origin <origin>   extra browser origin allowed to connect",
            "  --stale-after-ms <ms>     missed-heartbeat window before stale (default 30000)",
            "  --gone-after-ms <ms>      stale window before gone (default 300000)",
            "  --web-dist <dir>          built web app directory",
            "  --log-level <level>       silent, info, debug or trace",
            "",
            "PISWITCH_TOKEN must be set; it is the bearer token for /ext.",
          ].join("\n"),
        )
        process.exit(0)
        break
      default:
        throw new Error(`unknown flag: ${flag}`)
    }
  }

  return options
}

const token = process.env.PISWITCH_TOKEN
if (!token) {
  console.error("PISWITCH_TOKEN must be set to the shared token the extension presents.")
  process.exit(1)
}

let options: CliOptions
try {
  options = parseArgs(process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}

const server = startServer({ ...options, token })
console.log(`PiSwitch server listening on ${server.httpUrl} (extension: ${server.httpUrl.replace("http", "ws")}/ext)`)

const shutdown = async () => {
  await server.stop()
  process.exit(0)
}
process.once("SIGINT", shutdown)
process.once("SIGTERM", shutdown)
