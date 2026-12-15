# One-time connected build on the local Docker Desktop Linux engine.
# Never mount the existing DB, credentials, attachment storage or host node_modules.
$ErrorActionPreference = 'Stop'

function Invoke-Docker {
    param([Parameter(Mandatory = $true)][string[]]$Arguments)
    & docker.exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed: $($Arguments[0])" }
}

Get-Command docker.exe -ErrorAction Stop | Out-Null
if ($env:DOCKER_HOST -or $env:BUILDX_BUILDER) {
    throw 'Refusing an overridden Docker host or builder. Use the local Docker Desktop context.'
}
$context = (Invoke-Docker -Arguments @('context','show')).Trim()
$endpoint = (Invoke-Docker -Arguments @('context','inspect',$context,'--format','{{.Endpoints.docker.Host}}')).Trim()
if ($endpoint -notin @('npipe:////./pipe/dockerDesktopLinuxEngine','npipe:////./pipe/docker_engine')) {
    throw 'The selected Docker context is not the local Windows Docker Desktop engine.'
}
$engine = (Invoke-Docker -Arguments @('info','--format','{{.OSType}}/{{.Architecture}}')).Trim()
if ($engine -notin @('linux/x86_64','linux/aarch64','linux/amd64','linux/arm64')) {
    throw 'Docker Desktop must use its Linux container engine.'
}
$arch = if ($engine -in @('linux/x86_64','linux/amd64')) { 'amd64' } else { 'arm64' }
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $root
try {
    foreach ($file in @('pnpm-lock.yaml','backend/package.json','frontend/package.json','packages/types/package.json','infra/offline.Dockerfile','.dockerignore')) {
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing build input: $file" }
    }
    # Preserve the installed local DB/Redis images; pull only missing prerequisites.
    # The base is pinned by digest for both builds in this run, not embedded credentials.
    $env:DOCKER_BUILDKIT = '1'
    $localTags = @(Invoke-Docker -Arguments @('image','ls','--format','{{.Repository}}:{{.Tag}}'))
    foreach ($image in @('node:24-bookworm-slim','postgres:16-alpine','redis:7-alpine','nginx:stable-alpine')) {
        if ($image -notin $localTags) { Invoke-Docker -Arguments @('pull',$image) }
    }
    $baseDigests = Invoke-Docker -Arguments @('image','inspect','node:24-bookworm-slim','--format','{{range .RepoDigests}}{{println .}}{{end}}')
    $baseRef = @($baseDigests | Where-Object { $_ -match '^(docker\.io/library/)?node@sha256:[0-9a-f]{64}$' } | Select-Object -First 1)
    if ($baseRef.Count -ne 1) { throw 'Could not identify the exact official Node image digest.' }
    foreach ($target in @('backend','frontend')) {
        $tag = "medcore-hms-${target}:offline-v1"
        Invoke-Docker -Arguments @('build','--file','infra/offline.Dockerfile','--target',$target,'--build-arg',"NODE_IMAGE=$($baseRef[0])",'--tag',$tag,'.')
        Invoke-Docker -Arguments @('run','--rm','--network','none','--cap-drop','ALL','--security-opt','no-new-privileges','--entrypoint','node',$tag,'/opt/medcore/infra/offline-image-smoke.cjs',$target)
    }
    foreach ($image in @('medcore-hms-backend:offline-v1','medcore-hms-frontend:offline-v1','postgres:16-alpine','redis:7-alpine','nginx:stable-alpine')) {
        $platform = (Invoke-Docker -Arguments @('image','inspect',$image,'--format','{{.Os}}/{{.Architecture}}')).Trim()
        if ($platform -cne "linux/$arch") { throw "Image architecture mismatch: $image" }
        $details = (Invoke-Docker -Arguments @('image','inspect',$image,'--format','{{.Id}} {{.Os}}/{{.Architecture}} {{.Size}} bytes')).Trim()
        Write-Host "$image $details"
    }
    Write-Host 'STEP 4.6a OFFLINE IMAGE BUILD CHECK PASSED'
}
finally { Pop-Location }
