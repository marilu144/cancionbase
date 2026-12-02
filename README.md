# cancionbase API

API REST en **Node.js sin framework** (módulo `http`) + **MySQL** (`mysql2`) para gestionar canciones.
Está desplegada en **Railway** y la consume una app Android (Kotlin + Volley).

Cubre los requisitos de la evaluación:

- **R1** Buscar una canción por su código.
- **R2** Agregar una canción.
- **R3** Actualizar una canción.
- **R4** Eliminar una canción.

Todas las rutas de datos están protegidas con una **API key** (cabecera `X-API-Key`).

## Estructura

| Archivo | Para qué sirve |
|---|---|
| `server.js` | Punto de entrada (`npm start`): lee variables de entorno, valida `API_KEY`, crea el pool y escucha. |
| `src/servidor.js` | `crearServidor({ pool, apiKey })`: rutas, validación, autenticación y respuestas. |
| `db/cancionbase.sql` | Esquema de la base + 3 canciones de ejemplo. |
| `test/` | Pruebas automáticas (`node:test`). |
| `scripts/prueba_humo.js` | Prueba de humo contra el servidor desplegado. |

## Variables de entorno

| Variable | Descripción |
|---|---|
| `MYSQLHOST`, `MYSQLPORT`, `MYSQLUSER`, `MYSQLPASSWORD`, `MYSQLDATABASE` | Conexión a MySQL (Railway las inyecta). |
| `API_KEY` | Clave secreta de la API. **Obligatoria, mínimo 24 caracteres**; si falta, el servidor no arranca. |
| `PORT` | Puerto HTTP (Railway lo define; por defecto 3000). |

Ver `.env.example`. El archivo `.env` real **nunca** se sube a git.

### Generar la clave

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### Configurar `API_KEY` en Railway

1. Abre el proyecto en Railway → servicio de la **API** (no el de MySQL) → pestaña **Variables**.
2. **New Variable** → nombre `API_KEY`, valor: la clave generada → guardar.
3. Railway redespliega el servicio. Revisa en **Deployments → Logs** que aparezca `API lista`.

> Aviso: el plan gratuito de Railway puede **dormir** el servicio cuando no se usa.
> La primera petición después de un rato puede tardar varios segundos.

## Endpoints

Todas las respuestas son JSON (`Content-Type: application/json; charset=utf-8`) con `Cache-Control: no-store`.
Salvo `GET /` y `GET /health`, todas exigen la cabecera `X-API-Key`.

Objeto canción:

```json
{"codigo_cancion":1,"titulo":"De música ligera","artista":"Soda Stereo","anio_publicacion":1990,"reproducciones":1500000}
```

| Req. | Método y ruta | Cuerpo | Éxito | Errores |
|---|---|---|---|---|
| — | `GET /` y `GET /health` (públicas) | — | `200 {"ok":true,"mensaje":"cancionbase responde"}` | — |
| R1 | `GET /cancion?codigo=N` | — | `200 {"ok":true,"cancion":{...}}` | `400` código inválido, `404` no existe |
| — | `GET /canciones[?artista=&titulo=&anio=]` | — | `200 {"ok":true,"total":N,"canciones":[...]}` | `400` si `anio` no es entero |
| R2 | `POST /cancion` | JSON `{"titulo","artista","anio_publicacion","reproducciones"?}` | `201 {"ok":true,"cancion":{...con codigo_cancion asignado}}` | `400` validación |
| R3 | `PUT /cancion?codigo=N` | JSON con los **4 campos** (reemplazo completo) | `200 {"ok":true,"cancion":{...}}` | `400` validación o código, `404` no existe |
| R4 | `DELETE /cancion?codigo=N` | — | `200 {"ok":true,"mensaje":"cancion eliminada","codigo":N}` | `400` código inválido, `404` no existe |

Filtros de `GET /canciones`: `artista` y `titulo` buscan texto **contenido** (sin distinguir mayúsculas);
`anio` es exacto. Los filtros vacíos se ignoran.

### Errores (`{"ok":false,"error":"<texto>"}`)

| Código | `error` | Cuándo |
|---|---|---|
| 400 | `codigo invalido` | `codigo` ausente, no entero o ≤ 0 |
| 400 | `cuerpo json invalido` | el cuerpo no es JSON válido o no es un objeto |
| 400 | `titulo invalido (1 a 150 caracteres)` | + `"campo":"titulo"` |
| 400 | `artista invalido (1 a 100 caracteres)` | + `"campo":"artista"` |
| 400 | `anio_publicacion invalido (1900 a AAAA)` | + `"campo":"anio_publicacion"` (AAAA = año actual + 1) |
| 400 | `reproducciones invalido (entero >= 0)` | + `"campo":"reproducciones"` |
| 400 | `anio invalido` | filtro `anio` no entero |
| 401 | `api key invalida o ausente` | falta `X-API-Key` o no coincide |
| 404 | `cancion no encontrada` | R1, R3 o R4 con código inexistente |
| 404 | `ruta no encontrada` | ruta desconocida |
| 405 | `metodo no permitido` | método no admitido (incluye cabecera `Allow`) |
| 413 | `cuerpo demasiado grande` | cuerpo mayor a 10 KB |
| 500 | `error de base de datos` | fallo interno (sin detalles) |

### Reglas

- `titulo`: texto, con `trim`, 1 a 150 caracteres.
- `artista`: **nombre** del artista (1 a 100). Si no existe, se crea; si existe, se reutiliza.
- `anio_publicacion`: número entero (no texto) entre 1900 y el año actual + 1.
- `reproducciones`: entero entre 0 y 2147483647. Opcional en `POST` (0 por defecto), obligatorio en `PUT`.
- `DELETE` borra solo la canción; el artista se conserva.
- Los campos desconocidos se ignoran.

## Ejemplos con `curl`

Define primero las variables (nunca pegues la clave real en archivos del repo):

```bash
export URL_BASE="https://cancionbase-production.up.railway.app"
export API_KEY="<tu clave>"
```

**R1 – Buscar por código**

```bash
curl -s "$URL_BASE/cancion?codigo=1" -H "X-API-Key: $API_KEY"
```

**R2 – Agregar**

```bash
curl -s -X POST "$URL_BASE/cancion" \
  -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"titulo":"Eres","artista":"Café Tacvba","anio_publicacion":2003,"reproducciones":100}'
```

**R3 – Actualizar (los 4 campos)**

```bash
curl -s -X PUT "$URL_BASE/cancion?codigo=4" \
  -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  -d '{"titulo":"Eres (en vivo)","artista":"Café Tacvba","anio_publicacion":2004,"reproducciones":250}'
```

**R4 – Eliminar**

```bash
curl -s -X DELETE "$URL_BASE/cancion?codigo=4" -H "X-API-Key: $API_KEY"
```

Listado con filtros:

```bash
curl -s "$URL_BASE/canciones?artista=soda&anio=1990" -H "X-API-Key: $API_KEY"
```

## Pruebas

Requiere Node.js 20 o superior.

```bash
npm install
npm test
```

- `test/unitarias.test.js` no necesita base de datos (autenticación, rutas, validaciones, 413, errores 500).
- `test/integracion.test.js` corre contra un **MySQL/MariaDB real**. Se **omite** si no defines
  `PRUEBA_MYSQL_HOST`. La base indicada en `PRUEBA_MYSQL_DATABASE` (por defecto `cancionbase_pruebas`)
  **se borra y se recrea** en cada ejecución, por eso su nombre debe terminar en `_pruebas`.
  **Nunca** la apuntes a la base de Railway.

```bash
PRUEBA_MYSQL_HOST=127.0.0.1 PRUEBA_MYSQL_PORT=3306 PRUEBA_MYSQL_USER=root PRUEBA_MYSQL_PASSWORD= npm test
```

En PowerShell:

```powershell
$env:PRUEBA_MYSQL_HOST="127.0.0.1"; $env:PRUEBA_MYSQL_USER="root"; npm test
```

## Prueba de humo (servidor desplegado)

Recorre `/health` → sin clave (401) → `POST` → `GET` → `PUT` → `GET` → `DELETE` → `GET` (404) con una
canción llamada `PRUEBA-HUMO-<marca de tiempo>` y siempre intenta borrarla al final.

```bash
API_KEY="<tu clave>" npm run prueba:humo
# otra URL: URL_BASE="https://..." API_KEY="<tu clave>" npm run prueba:humo
```

Nota: el artista `PRUEBA-HUMO` queda creado en la base (la API nunca borra artistas).
