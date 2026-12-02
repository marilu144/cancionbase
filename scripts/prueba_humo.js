// =====================================================================
// Prueba de humo contra el servidor DESPLEGADO (Railway).
//
// Uso (PowerShell):
//   $env:API_KEY = "<tu clave>"; npm run prueba:humo
//   # opcional: $env:URL_BASE = "https://otra-url"
//
// Recorre el CRUD completo con una canción de prueba y SIEMPRE intenta
// borrarla al final, aunque falle algún paso. Nunca imprime la clave.
// Sale con código 1 si algún paso falla.
// =====================================================================
const URL_BASE = (process.env.URL_BASE || 'https://cancionbase-production.up.railway.app').replace(/\/+$/, '');
const API_KEY = process.env.API_KEY;

if (!API_KEY) {
  console.error('Falta la variable de entorno API_KEY (no se imprimirá su valor).');
  process.exit(1);
}

const resultados = []; // { paso, ok, detalle }

// Hace una petición y devuelve { status, json }. Timeout de 60 s porque
// el plan gratuito de Railway puede estar "dormido" en la primera llamada.
async function pedir(metodo, ruta, { cuerpo, conClave = true } = {}) {
  const headers = {};
  if (conClave) headers['X-API-Key'] = API_KEY;
  if (cuerpo !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(URL_BASE + ruta, {
    method: metodo,
    headers,
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(60000),
  });
  let json = null;
  try {
    json = await r.json();
  } catch {
    /* no era JSON */
  }
  return { status: r.status, json };
}

// Ejecuta un paso: "comprobar" debe devolver true si todo está bien.
async function paso(nombre, fn) {
  try {
    const { ok, detalle } = await fn();
    resultados.push({ paso: nombre, ok, detalle });
    return ok;
  } catch (e) {
    resultados.push({ paso: nombre, ok: false, detalle: `excepción: ${e.message}` });
    return false;
  }
}

async function main() {
  const marca = new Date().toISOString().replace(/[-:.TZ]/g, '');
  const titulo = `PRUEBA-HUMO-${marca}`;
  const anio = new Date().getFullYear();
  let codigo = null;

  await paso('GET /health', async () => {
    const r = await pedir('GET', '/health', { conClave: false });
    return { ok: r.status === 200 && r.json?.ok === true, detalle: `HTTP ${r.status}` };
  });

  await paso('sin clave -> 401', async () => {
    const r = await pedir('GET', '/canciones', { conClave: false });
    return { ok: r.status === 401, detalle: `HTTP ${r.status}` };
  });

  try {
    await paso('POST /cancion (R2)', async () => {
      const r = await pedir('POST', '/cancion', {
        cuerpo: { titulo, artista: 'PRUEBA-HUMO', anio_publicacion: anio, reproducciones: 1 },
      });
      codigo = r.json?.cancion?.codigo_cancion ?? null;
      return { ok: r.status === 201 && Number.isInteger(codigo), detalle: `HTTP ${r.status}, codigo=${codigo}` };
    });

    if (codigo !== null) {
      await paso('GET /cancion (R1)', async () => {
        const r = await pedir('GET', `/cancion?codigo=${codigo}`);
        return { ok: r.status === 200 && r.json?.cancion?.titulo === titulo, detalle: `HTTP ${r.status}` };
      });

      await paso('PUT /cancion (R3)', async () => {
        const r = await pedir('PUT', `/cancion?codigo=${codigo}`, {
          cuerpo: { titulo: titulo + '-EDITADA', artista: 'PRUEBA-HUMO', anio_publicacion: anio, reproducciones: 2 },
        });
        return { ok: r.status === 200 && r.json?.cancion?.reproducciones === 2, detalle: `HTTP ${r.status}` };
      });

      await paso('GET tras PUT', async () => {
        const r = await pedir('GET', `/cancion?codigo=${codigo}`);
        const c = r.json?.cancion;
        return { ok: r.status === 200 && c?.titulo === titulo + '-EDITADA' && c?.reproducciones === 2, detalle: `HTTP ${r.status}` };
      });
    }
  } finally {
    // Limpieza: se intenta SIEMPRE que se haya creado la canción.
    if (codigo !== null) {
      await paso('DELETE /cancion (R4)', async () => {
        const r = await pedir('DELETE', `/cancion?codigo=${codigo}`);
        return { ok: r.status === 200 && r.json?.codigo === codigo, detalle: `HTTP ${r.status}` };
      });

      await paso('GET tras DELETE -> 404', async () => {
        const r = await pedir('GET', `/cancion?codigo=${codigo}`);
        return { ok: r.status === 404, detalle: `HTTP ${r.status}` };
      });
    }
  }

  // Tabla de resultados.
  console.log(`\nPrueba de humo contra ${URL_BASE}\n`);
  const ancho = Math.max(...resultados.map((r) => r.paso.length));
  for (const r of resultados) {
    console.log(`${r.ok ? '✔' : '✘'}  ${r.paso.padEnd(ancho)}  ${r.detalle}`);
  }
  const fallos = resultados.filter((r) => !r.ok).length;
  if (codigo === null) {
    console.log('\nNo se creó la canción de prueba, así que no hubo nada que borrar.');
  }
  console.log(fallos ? `\n${fallos} paso(s) fallaron.` : '\nTodo correcto.');
  process.exitCode = fallos ? 1 : 0;
}

main().catch((e) => {
  console.error('Error inesperado:', e.message);
  process.exitCode = 1;
});
