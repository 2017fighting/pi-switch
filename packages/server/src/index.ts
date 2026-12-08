import { runCli, startServer } from "./cli"

const code = await runCli(process.argv.slice(2), {
  env: process.env,
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
  startServer,
  onSignal: (signal, handler) => {
    process.once(signal, handler)
  },
  exit: (exitCode) => process.exit(exitCode),
})

if (code !== 0) process.exit(code)
