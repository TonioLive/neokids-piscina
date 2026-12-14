<#
  Configura los secretos del repositorio SIN teclear credenciales:
  las lee del pool-config.php que ya usa tu XAMPP y las envía cifradas a GitHub con gh.
  Requisitos: GitHub CLI (winget install GitHub.cli) y haber hecho "gh auth login".
  Uso (PowerShell, dentro de la carpeta del proyecto):
     powershell -ExecutionPolicy Bypass -File scripts\setup-secrets.ps1
#>
param(
  [string]$Repo = "TonioLive/neokids-piscina",
  [string]$Config = "C:\xampp\nueva.neo-kids.es\.private\pool-config.php",
  [switch]$KeepKeys   # no regenerar DATA_KEY/VAPID (si ya tienes dispositivos activados)
)
$ErrorActionPreference = "Stop"

function Find-Php {
  foreach ($p in @("C:\xampp\php\php.exe", "C:\xampp\nueva.neo-kids.es\.private\php85\php.exe")) { if (Test-Path $p) { return $p } }
  $cmd = Get-Command php -ErrorAction SilentlyContinue; if ($cmd) { return $cmd.Source }
  throw "No encuentro php.exe. Indica la ruta editando Find-Php."
}
if (-not (Get-Command gh -ErrorAction SilentlyContinue) -and (Test-Path "C:\Program Files\GitHub CLI\gh.exe")) { $env:Path += ";C:\Program Files\GitHub CLI" }
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw "Falta GitHub CLI: winget install GitHub.cli y después gh auth login" }
if (-not (Test-Path $Config)) { throw "No encuentro $Config" }

$php = Find-Php
$cfgPath = $Config.Replace('\', '/')
$json = & $php -r "echo json_encode(require '$cfgPath');"
$cfg = $json | ConvertFrom-Json

function Set-Secret($name, $value) {
  if ([string]::IsNullOrWhiteSpace($value)) { Write-Warning "$name vacío en pool-config.php, se omite"; return }
  gh secret set $name -R $Repo --body "$value" | Out-Null
  Write-Host "  secreto $name ✓"
}
function Set-Var($name, $value) { gh variable set $name -R $Repo --body $value | Out-Null; Write-Host "  variable $name ✓" }

Write-Host "Credenciales de los equipos (desde pool-config.php):"
Set-Secret CONTROLLER_USER     $cfg.controller_user
Set-Secret CONTROLLER_PASSWORD $cfg.controller_password
Set-Secret VISTA_USER          $cfg.vista_user
Set-Secret VISTA_PASSWORD      $cfg.vista_password
Set-Secret VISTA_POOL_ID       $cfg.vista_pool
# La dirección de los controladores se toma del connector.php del XAMPP (así no queda escrita en el repo).
$connector = Get-Content -Raw "C:\xampp\nueva.neo-kids.es\gestion\piscina\connector.php"
if ($connector -match "base='http://([^':/]+):") { $ctrlHost = $Matches[1] } else { throw "No encuentro la dirección de los controladores en connector.php" }
Set-Secret CONTROLLER_HOST $ctrlHost

if (-not $KeepKeys) {
  Write-Host "Claves de cifrado y avisos (nuevas):"
  $keys = (node scripts/generate-keys.mjs) | ConvertFrom-Json
  Set-Secret DATA_KEY          $keys.DATA_KEY
  Set-Secret VAPID_PRIVATE_KEY $keys.VAPID_PRIVATE_KEY
  Set-Var VAPID_PUBLIC_KEY $keys.VAPID_PUBLIC_KEY
  Set-Secret VAPID_SUBJECT "mailto:$($cfg.vista_user)"
  $owner, $name = $Repo.Split('/')
  $link = "https://$($owner.ToLower()).github.io/$name/#k=$($keys.DATA_KEY)"
  $link | Set-Content -Encoding UTF8 -Path "$env:USERPROFILE\Desktop\enlace-activacion-piscina.txt"
  Write-Host ""
  Write-Host "ENLACE DE ACTIVACIÓN (guardado también en el Escritorio):" -ForegroundColor Cyan
  Write-Host $link -ForegroundColor Cyan
  Write-Host "Ábrelo o pégalo en la app de cada dispositivo. No lo compartas: es la llave de tus datos."
}

Write-Host ""
Write-Host "Lanzando el primer ciclo del monitor..."
gh workflow run monitor.yml -R $Repo | Out-Null
Write-Host "Listo. Sigue la ejecución en https://github.com/$Repo/actions"
