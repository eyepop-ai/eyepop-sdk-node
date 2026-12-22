// Usage: node scripts/refuse-version-5.mjs <release tag>
// Fails when the release tag or the version of any workspace is 5.0.0 or later, prereleases included.
// Version 5 and later belong to the new SDK, https://github.com/eyepop-ai/eyepop-sdk.
import { readFileSync } from 'node:fs'

const readJson = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))

const versions = [
    ['release tag', process.argv[2] ?? ''],
    ...readJson('../package.json').workspaces.map(workspace => {
        const { name, version } = readJson(`../${workspace}/package.json`)
        return [name, version]
    }),
]

const refused = versions.filter(([, version]) => {
    const major = /^v?(\d+)\./.exec(version)?.[1]
    return major === undefined || Number(major) >= 5
})

for (const [name, version] of refused) {
    console.error(`${name} ${version || '(missing)'} cannot be released from this repository: it stays below 5.0.0. Version 5 and later come from eyepop-ai/eyepop-sdk.`)
}
process.exitCode = refused.length > 0 ? 1 : 0
