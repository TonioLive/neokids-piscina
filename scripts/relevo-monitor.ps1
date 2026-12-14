# Rescate local OPCIONAL del monitor de la piscina.
# El monitor ya se mantiene solo en GitHub (el job «relevo» encadena un ciclo cada 10 min).
# Esta tarea de Windows solo actúa si esa cadena se rompe (p. ej. una caída de GitHub):
# si lleva más de 25 min sin ejecutarse, lo relanza. También reactiva el workflow si GitHub lo
# desactiva (lo hace tras 60 días sin cambios en el repositorio).
# Usa la sesión de gh ya iniciada en este PC; no guarda ninguna clave.

$ErrorActionPreference = 'Stop'
$repo     = 'TonioLive/neokids-piscina'
$workflow = 'monitor.yml'
$maxAge   = 25   # minutos: solo rescata si la cadena de GitHub se ha parado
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
