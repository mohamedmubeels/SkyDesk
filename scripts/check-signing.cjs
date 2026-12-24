const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const { version } = require(path.join(ROOT, 'package.json'))
const ARTIFACTS = [
  path.join(ROOT, 'out', `SkyDesk Preview Setup ${version}.exe`),
  path.join(ROOT, 'out', 'win-unpacked', 'SkyDesk Preview.exe')
]
const CODE_SIGNING_EKU = '1.3.6.1.5.5.7.3.3'

function runPowerShellJson(script, args = []) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const stdout = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded, ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  ).trim()
  return stdout ? JSON.parse(stdout) : null
}

function getCodeSigningCerts() {
  const ps = `
    $certs = @(Get-ChildItem -Path Cert:\\CurrentUser\\My -ErrorAction SilentlyContinue |
      Where-Object {
        $_.EnhancedKeyUsageList | Where-Object { $_.ObjectId -eq '${CODE_SIGNING_EKU}' }
      } |
      ForEach-Object {
        [PSCustomObject]@{
          Subject = $_.Subject
          Thumbprint = $_.Thumbprint
          NotBefore = $_.NotBefore.ToString('o')
          NotAfter = $_.NotAfter.ToString('o')
          HasPrivateKey = [bool]$_.HasPrivateKey
        }
      })
    ConvertTo-Json -InputObject $certs -Compress
  `
  try {
    const res = runPowerShellJson(ps)
    return Array.isArray(res) ? res : res ? [res] : []
  } catch (err) {
    return { error: err.message }
  }
}

function getAuthenticodeSignature(filePath) {
  const escaped = filePath.replace(/'/g, "''")
  const ps = `
    $sig = Get-AuthenticodeSignature -LiteralPath '${escaped}'
    [PSCustomObject]@{
      Status = $sig.Status.ToString()
      StatusMessage = $sig.StatusMessage
      Subject = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { $null }
      Thumbprint = if ($sig.SignerCertificate) { $sig.SignerCertificate.Thumbprint } else { $null }
      NotAfter = if ($sig.SignerCertificate) { $sig.SignerCertificate.NotAfter.ToString('o') } else { $null }
      TimeStamper = if ($sig.TimeStamperCertificate) { $sig.TimeStamperCertificate.Subject } else { $null }
    } | ConvertTo-Json -Compress
  `
  return runPowerShellJson(ps)
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

async function main() {
  const requireSigned = process.argv.includes('--require-signed')
  const hasCscLink = Boolean(process.env.CSC_LINK && process.env.CSC_LINK.trim())
  const hasWinCscLink = Boolean(process.env.WIN_CSC_LINK && process.env.WIN_CSC_LINK.trim())
  const certsResult = getCodeSigningCerts()
  const certs = Array.isArray(certsResult) ? certsResult : []
  const now = Date.now()
  const validStoreCerts = certs.filter(c => c.HasPrivateKey && Date.parse(c.NotAfter) > now)
  const hasCertConfigured = hasCscLink || hasWinCscLink || validStoreCerts.length > 0

  console.log('=== SkyDesk Code-Signing Readiness & Artifact Check ===')
  console.log(`CSC_LINK: ${hasCscLink ? 'set' : 'unset'}`)
  console.log(`WIN_CSC_LINK: ${hasWinCscLink ? 'set' : 'unset'}`)
  if (Array.isArray(certsResult)) {
    console.log(`Cert:\\CurrentUser\\My (Code Signing EKU ${CODE_SIGNING_EKU}): ${certs.length} found (${validStoreCerts.length} valid with private key)`)
    for (const cert of certs) {
      console.log(`  - Subject=${cert.Subject} Thumbprint=${cert.Thumbprint} NotAfter=${cert.NotAfter} HasPrivateKey=${cert.HasPrivateKey}`)
    }
  } else {
    console.log(`Cert:\\CurrentUser\\My query failed: ${certsResult.error}`)
  }

  let missingArtifact = false
  let allSigned = true

  for (const artifactPath of ARTIFACTS) {
    const relPath = path.relative(ROOT, artifactPath)
    console.log('')
    console.log(`Artifact: ${relPath}`)
    if (!fs.existsSync(artifactPath)) {
      console.log('  Exists: false (MISSING)')
      missingArtifact = true
      allSigned = false
      continue
    }

    const stat = fs.statSync(artifactPath)
    const sha256 = await sha256File(artifactPath)
    const sig = getAuthenticodeSignature(artifactPath)
    const isSigned = sig && sig.Status === 'Valid'
    if (!isSigned) allSigned = false

    const verdict = isSigned
      ? 'SIGNED'
      : hasCertConfigured
        ? `UNSIGNED / INVALID SIGNATURE (Status=${sig?.Status || 'Unknown'})`
        : 'UNSIGNED (no valid Windows Code Signing certificate configured)'

    console.log(`  Size: ${stat.size} bytes`)
    console.log(`  SHA-256: ${sha256}`)
    console.log(`  Authenticode Status: ${sig?.Status || 'Unknown'}`)
    if (sig?.StatusMessage) console.log(`  StatusMessage: ${sig.StatusMessage}`)
    if (sig?.Subject) console.log(`  Signer: ${sig.Subject} (${sig.Thumbprint})`)
    if (sig?.TimeStamper) console.log(`  Timestamp: ${sig.TimeStamper}`)
    console.log(`  Verdict: ${verdict}`)
  }

  console.log('')
  if (missingArtifact) {
    console.error('Overall Signing Check: FAILED (one or more build artifacts missing; run `npm run installer`).')
    process.exitCode = 1
    return
  }

  if (allSigned) {
    console.log('Overall Signing Check: SIGNED')
    return
  }

  const overall = hasCertConfigured
    ? 'UNSIGNED / NOT VALIDLY SIGNED'
    : 'UNSIGNED (no valid Windows Code Signing certificate configured)'
  console.log(`Overall Signing Check: ${overall}`)
  if (requireSigned) {
    process.exitCode = 1
  }
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
