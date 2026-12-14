# Relevo local del monitor de la piscina.
# El programador de GitHub (cron) a veces se retrasa o no se dispara. Esta tarea de
# Windows se ejecuta cada 10 min en el PC del XAMPP: si GitHub lleva más de 8 min sin
# lanzar el monitor, lo lanza ella. También reactiva el workflow si GitHub lo
# desactiva (lo hace tras 60 días sin cambios en el repositorio).
# Usa la sesión de gh ya iniciada en este PC; no guarda ninguna clave.

$ErrorActionPreference = 'Stop'
$repo     = 'TonioLive/neokids-piscina'
$workflow = 'monitor.yml'
$maxAge   = 8    # minutos (la tarea corre cada 10: así el ritmo queda en 10 min)
$gh       = 'C:\Program Files\GitHub CLI\gh.exe'
$logDir   = Join-Path $PSScriptRoot '..\logs'
$log      = Join-Path $logDir 'relevo.log'

function Write-Log([string]$msg) {
  if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
  if ((Test-Path $log) -and (Get-Item $log).Length -gt 512KB) { Move-Item $log "$log.1" -Force }
  Add-Content -Path $log -Encoding utf8 -Value ("{0:yyyy-MM-dd HH:mm:ss}  {1}" -f (Get-Date), $msg)
}

try {
  $state = & $gh api "repos/$repo/actions/workflows/$workflow" --jq '.state'
  if ($LASTEXITCODE -ne 0) { throw "gh no responde (¿sesión cerrada?)" }
  if ($state -ne 'active') {
    & $gh workflow enable $workflow -R $repo | Out-Null
    Write-Log "Workflow estaba '$state': reactivado."
  }

  $runs = & $gh run list -R $repo -w $workflow -L 5 --json createdAt,status | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0) { throw "No se pudo leer la lista de ejecuciones" }

  $pending = @($runs | Where-Object { $_.status -ne 'completed' })
  if ($pending.Count -gt 0) { exit 0 }   # ya hay una en marcha o en cola

  $last = if ($runs) { [DateTime]::Parse($runs[0].createdAt).ToUniversalTime() } else { [DateTime]::MinValue }
  $age  = ((Get-Date).ToUniversalTime() - $last).TotalMinutes
  if ($age -lt $maxAge) { exit 0 }

  & $gh workflow run $workflow -R $repo | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "No se pudo lanzar el workflow" }
  Write-Log ("Lanzado: la última ejecución era de hace {0:N0} min." -f $age)
} catch {
  Write-Log "ERROR: $($_.Exception.Message)"
  exit 1
}
