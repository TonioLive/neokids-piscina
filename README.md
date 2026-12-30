# Piscina NeoKids · monitor en tiempo real

PWA estilo iOS (liquid glass) que muestra el estado de la piscina y avisa al móvil cuando algo falla.

```
GitHub Actions (cada 5 min)                         Rama «datos» (lecturas, al instante)
 ├─ Controlador agua   :8085 ─┐                      ├─ now.enc.json      estado, ~8 KB (AES-256-GCM)
 ├─ Controlador aire   :8086 ─┼─► reglas + incid. ──►├─ history.enc.json  48 h, solo si falta un tramo
 └─ VistaPool (Firestore) ────┘        │             ├─ status.enc.json   estado interno del monitor
                                       │             └─ tv.json           panel de TV (público)
                                       ├─► Web Push (VAPID) ─► iPhone / Mac / Android
                                       └─► GitHub Pages: la app (index.html, app.js, sw.js) y copia de respaldo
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

## Panel de las TVs y registro diario

- **Panel de TV**: `https://toniolive.github.io/neokids-piscina/panel-tv/` (pantalla completa, sin contraseña). Muestra hora y fecha de Madrid, temperatura y humedad ambiente, CO₂, turbidez, cloro libre, cloro combinado, pH y temperatura del agua. Lee `data/tv.json`, que el monitor publica **sin cifrar** con solo esos 8 valores. `?demo` muestra datos de ejemplo.
- **Registro diario**: `panel-tv/admin/` (con la contraseña de la app). Cloro libre, cloro combinado, CO₂ y turbidez, que no miden los equipos. Al guardar, la página lanza el workflow con el input `cmd` y espera a que el monitor lo publique (30 s – 2 min).
- **Aviso de las 9:00** (hora de Madrid): una vez al día, solo si aún no se ha registrado nada ese día. Al tocarlo se abre el registro diario.
- **Silenciar un dispositivo** (Avisos → Silenciar este dispositivo): 1 h, 2 h, 6 h, todo el día o hasta reactivarlo. El monitor deja de enviarle avisos (excepto el de prueba).
- **Clave de escritura** (`WRITE_TOKEN`): token *fine-grained* de GitHub con permiso solo **Actions: Read and write** sobre este repositorio. El monitor lo publica cifrado con `DATA_KEY` en `data/write.enc.json`, así que solo lo abren los dispositivos con la contraseña. Para cambiarlo: `gh secret set WRITE_TOKEN`.
- Rangos del registro (RD 742/2013): cloro libre 0,5–2,0 mg/l, cloro combinado ≤ 0,6 mg/l, turbidez ≤ 5 UNF. Fuera de rango → aviso, igual que el resto.

## Velocidad de las lecturas

- **Las lecturas no pasan por GitHub Pages.** Pages tarda hasta 20 min en servir un despliegue nuevo (medido: con despliegues correctos cada 5 min seguía sirviendo datos de hace 19 min). Ahora cada ciclo hace *force-push* de `web/data/` a la rama `datos` (un solo commit, sin historial) y la app los lee por la API de GitHub, que los da al momento.
- **Orden de lectura en la app:** API con el token de la app (5000 consultas/h) → API sin token (60/h por conexión) → `raw.githubusercontent.com` (caché de 5 min) → copia en Pages. Con ETag: si no hay lectura nueva GitHub responde 304 sin datos.
- **Al abrir la app** se pinta al momento la última copia guardada en el dispositivo y luego llega la de red. El historial de 48 h se guarda en el dispositivo y solo se descarga si falta un tramo; `now.enc.json` trae la última hora.
- **Recargas:** la app pregunta justo cuando toca la lectura siguiente (cada 5 min + 35 s), al volver a primer plano y al recuperar la conexión. Si deslizas y no hay nada nuevo, te dice cuándo llega la siguiente.
- **Pages** solo se despliega con cambios de la app (push a `main`) y cada 30 min como respaldo.

## Avisos

- Se abre una incidencia cuando un equipo no responde, se desconecta o tiene datos antiguos, o cuando un valor vigilado sale de su rango.
- **Confirmación rápida:** si aparece un problema nuevo, el monitor vuelve a leer ese equipo a los 45 s (`recheck_seconds`) en el mismo ciclo. Si sigue mal, avisa ya (como mucho ~6 min desde que pasa); si se ha arreglado solo, no avisa. Ya no hay que esperar al ciclo siguiente.
- **Silenciar y registro diario:** la orden se ve aplicada al instante en la app y el monitor la confirma en unos 20–40 s (no relee los equipos si la última lectura tiene menos de 4 min, y ya no espera a GitHub Pages).
- Se manda un solo aviso por incidencia y otro cuando se recupera.

## Límites conocidos

- El cron de GitHub es *best effort*; el ritmo lo marca el job «relevo» (un ciclo cada 5 min). La app avisa si pasan más de 20 min sin publicar.
- Si GitHub Actions deja de ejecutarse, nadie avisa de que el monitor está parado. Para resolverlo está pensada la fase 2 (Cloudflare Worker con cron de 1 min y alta de avisos en un toque).
- Los controladores 8085/8086 están publicados por http en DDNS. Lo recomendable es cerrarlos y usar Cloudflare Tunnel o VPN.

## Desarrollo

```bash
npm test                         # conectores contra un controlador simulado, reglas, cifrado
DATA_KEY=… CONTROLLER_USER=… … npm run collect   # un ciclo en local → web/data/status.enc.json
npx http-server web              # y abre /?demo para ver datos de ejemplo
```
