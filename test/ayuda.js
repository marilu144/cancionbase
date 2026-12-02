// Utilidades compartidas por las pruebas (no contiene pruebas).
const { crearServidor } = require('../src/servidor');

// Clave FALSA, solo para pruebas. Nunca uses aquí la clave real.
const CLAVE_PRUEBA = 'clave-de-prueba-falsa-0123456789abcdef';

// Levanta el servidor en un puerto libre (listen(0)) y devuelve:
// - base: URL base, ej. http://127.0.0.1:54321
// - pedir(ruta, opciones): hace fetch y devuelve { status, headers, json }
// - cerrar(): apaga el servidor
async function levantar(pool) {
  const servidor = crearServidor({ pool, apiKey: CLAVE_PRUEBA });
  await new Promise((resolve) => servidor.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${servidor.address().port}`;

  async function pedir(ruta, { metodo = 'GET', cuerpo, clave = CLAVE_PRUEBA, cabeceras = {} } = {}) {
    const headers = { ...cabeceras };
    if (clave !== null) headers['X-API-Key'] = clave;
    let body;
    if (cuerpo !== undefined) {
      // Si es string se manda tal cual (para probar JSON roto); si no, JSON.
      body = typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo);
    }
    const r = await fetch(base + ruta, { method: metodo, headers, body });
    const texto = await r.text();
    let json = null;
    try {
      json = JSON.parse(texto);
    } catch {
      /* respuesta no JSON */
    }
    return { status: r.status, headers: r.headers, json, texto };
  }

  async function cerrar() {
    servidor.closeAllConnections?.();
    await new Promise((resolve) => servidor.close(resolve));
  }

  return { base, pedir, cerrar };
}

module.exports = { CLAVE_PRUEBA, levantar };
