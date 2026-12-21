/** Go's OS and arch names, matching the files Coder publishes under `/bin/`. */
export function binaryName(platform = process.platform, arch = process.arch): string {
  const goos = platform === 'win32' ? 'windows' : platform
  const goarch = arch === 'arm' ? 'armv7' : arch === 'x64' ? 'amd64' : arch
  const suffix = goos === 'windows' ? '.exe' : ''
  return `coder-${goos}-${goarch}${suffix}`
}

export type Triple = [number, number, number]

const MIN_CODER: Triple = [2, 29, 0]

export function numericVersion(raw: string): Triple | null {
  const match = /v?(\d+)\.(\d+)\.(\d+)/.exec(raw)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function sameTriple(left: string, right: string): boolean {
  const a = numericVersion(left)
  const b = numericVersion(right)
  return a !== null && b !== null && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]
}

export function versionAtLeast(raw: string, min: Triple = MIN_CODER): boolean {
  const version = numericVersion(raw)
  if (!version) return false
  for (let i = 0; i < 3; i++) {
    if (version[i] > min[i]) return true
    if (version[i] < min[i]) return false
  }
  return true
}

export function tripleText(raw: string): string | null {
  const version = numericVersion(raw)
  return version ? `${version[0]}.${version[1]}.${version[2]}` : null
}
