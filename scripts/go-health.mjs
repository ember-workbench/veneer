import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function requireGoHealth(report) {
  const go = report.packages.find(pkg => pkg.path === 'go')
  if (!Number.isFinite(go?.health)) throw new Error('Skillsaw health: Go score is missing')
  if (!Number.isFinite(go.min)) throw new Error('Skillsaw health: Go minimum is missing')
  if (!Number.isFinite(report.margin)) throw new Error('Skillsaw health: margin is missing')
  const minimum = Math.max(95, go.min - report.margin)
  if (go.health < minimum)
    throw new Error(`Skillsaw health: Go scored ${go.health}; need ${minimum}`)
  return go.health
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  console.log(`Go adapter health: ${requireGoHealth(report)}/100`)
}
