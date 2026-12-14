# Piscina NeoKids · monitor en tiempo real

PWA estilo iOS (liquid glass) que muestra el estado de la piscina y avisa al móvil cuando algo falla.

```
GitHub Actions (cada 5 min)                        GitHub Pages (https)
 ├─ Controlador agua   :8085 ─┐                     ┌─ index.html · app.js (PWA)
 ├─ Controlador aire   :8086 ─┼─► reglas + incid. ─►│  data/status.enc.json (AES-256-GCM)
 └─ VistaPool (Firestore) ────┘        │            └─ sw.js (avisos push)
                                       └─► Web Push (VAPID) ─► iPhone / Mac / Android
```

- **Credenciales**: solo en *GitHub Secrets*. Nunca en el código ni en la web.
- **Datos**: se publican cifrados. Sin el enlace de activación (`#k=…`) no se pueden leer, aunque el repo sea público.
- **Lógica**: es la misma del módulo `gestion/piscina` del XAMPP (login con challenge MD5 de los controladores y Firestore de VistaPool), pasada a Node.
- **Rangos**: en `config/thresholds.json`. Si los editas y haces push, se aplican en el siguiente ciclo.

## Puesta en marcha (una sola vez, en el PC del XAMPP)

Requisitos: Node 20+ y GitHub CLI (`winget install GitHub.cli`, después `gh auth login`).

```powershell
cd C:\xampp\neokids-piscina
npm install
git init -b main; git add .; git commit -m "Monitor piscina v1"
gh repo create TonioLive/neokids-piscina --public --source . --push
```

1. En GitHub, ve a **Settings → Pages → Source** y elige **GitHub Actions**.
2. Ejecuta `powershell -ExecutionPolicy Bypass -File scripts\setup-secrets.ps1`.
   El script lee las credenciales de `.private\pool-config.php` (no hay que teclearlas), crea la clave de datos y las claves VAPID, las sube como secretos y lanza el primer ciclo. También deja el **enlace de activación** en tu Escritorio.
3. Abre ese enlace en el iPhone con Safari, pulsa **Compartir → Añadir a pantalla de inicio** y abre la app desde el icono. Si te pide la clave, pega el enlace.
4. Para activar los avisos, ve a **Avisos → Activar avisos → Copiar código** y pégalo como una línea nueva en la variable `PUSH_SUBSCRIPTIONS` (en *Settings → Secrets and variables → Actions → Variables*). Para probarlo, ve a **Actions → Monitor piscina → Run workflow** y marca «Enviar un aviso de prueba».

## Entrar con contraseña

En vez del enlace de activación se puede escribir una contraseña sencilla. `web/key.json` guarda la clave de datos cifrada con esa contraseña (PBKDF2-SHA256, 600 000 iteraciones); la contraseña no se guarda en ningún sitio. Para cambiarla:

```powershell
$env:APP_PASSWORD='nueva'; node scripts/set-password.mjs; Remove-Item Env:APP_PASSWORD
git add web/key.json; git commit -m "Nueva contraseña"; git push
```

Los dispositivos ya activados siguen funcionando; la nueva contraseña solo se pide al entrar en uno nuevo.

## Actualizaciones de la app

Cada publicación sella la app con una versión (`scripts/stamp-version.mjs`): una huella de los archivos de `web/`, así que solo cambia cuando cambia la app, no con cada lectura.

- Cuando la versión publicada cambia, el monitor envía un aviso push «Nueva versión de la app». Al tocarlo, la app se abre en **Ajustes**.
- La app consulta `version.json` cada minuto y al volver a primer plano. Si hay versión nueva, aparece un **punto rojo en Ajustes** y el botón **Actualizar app** la instala (actualiza el service worker, vacía la caché y recarga).
- El service worker revalida siempre con el servidor, así que normalmente basta con abrir la app; el botón es para cuando iOS la mantiene abierta en segundo plano.

## Avisos

- Se abre una incidencia cuando un equipo no responde, se desconecta o tiene datos antiguos, o cuando un valor vigilado sale de su rango.
- Tiene que repetirse **2 ciclos seguidos** antes de avisar (para evitar falsas alarmas), así que el aviso llega en unos 20 minutos.
- Se manda un solo aviso por incidencia y otro cuando se recupera.

## Límites conocidos

- El cron de GitHub es *best effort*: a veces se retrasa unos minutos. La app avisa si pasan más de 35 min sin publicar.
- Si GitHub Actions deja de ejecutarse, nadie avisa de que el monitor está parado. Para resolverlo está pensada la fase 2 (Cloudflare Worker con cron de 1 min y alta de avisos en un toque).
- Los controladores 8085/8086 están publicados por http en DDNS. Lo recomendable es cerrarlos y usar Cloudflare Tunnel o VPN.

## Desarrollo

```bash
npm test                         # conectores contra un controlador simulado, reglas, cifrado
DATA_KEY=… CONTROLLER_USER=… … npm run collect   # un ciclo en local → web/data/status.enc.json
npx http-server web              # y abre /?demo para ver datos de ejemplo
```
