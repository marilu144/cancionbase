// =====================================================================
// cancionbase: lógica del servidor HTTP (rutas, validación, API key).
//
// Este archivo NO abre ningún puerto ni lee variables de entorno.
// Solo exporta crearServidor({ pool, apiKey }), que devuelve un
// http.Server listo para que otro archivo haga .listen(...).
// Así lo podemos usar igual en producción (server.js) y en las pruebas
// (donde escuchamos en un puerto aleatorio con listen(0)).
// =====================================================================
const http = require('http');
const crypto = require('crypto');

// Tamaño máximo del cuerpo de una petición: 10 KB.
const LIMITE_CUERPO = 10 * 1024;

// Valor máximo de un INT con signo en MySQL.
const MAX_INT = 2147483647;

// Consulta base para devolver una canción con el NOMBRE de su artista.
// (En la tabla canciones solo guardamos id_artista; el JOIN trae el nombre.)
const SELECT_CANCION = `
  SELECT c.codigo_cancion, c.titulo, a.nombre AS artista,
         c.anio_publicacion, c.reproducciones
    FROM canciones c
    JOIN artistas a ON a.id_artista = c.id_artista`;

// ---------------------------------------------------------------------
// Errores "esperados": los lanzamos nosotros para cortar el flujo y
// responder con un código HTTP concreto (400, 404, 413...).
// Cualquier otro error (de la base, etc.) se convierte en un 500 genérico.
// ---------------------------------------------------------------------
class ErrorHttp extends Error {
  constructor(status, error, extra = {}) {
    super(error);
    this.status = status;
    this.cuerpo = { ok: false, error, ...extra };
  }
}

// Envía una respuesta JSON con las cabeceras que exige el contrato.
// Cache-Control: no-store evita que Volley (Android) muestre datos viejos.
function enviar(res, status, obj, cabecerasExtra = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...cabecerasExtra,
  });
  res.end(JSON.stringify(obj));
}

// ---------------------------------------------------------------------
// API key
// ---------------------------------------------------------------------

// Calcula el hash SHA-256 de un texto (devuelve 32 bytes).
function sha256(texto) {
  return crypto.createHash('sha256').update(String(texto), 'utf8').digest();
}

// Compara la clave recibida con la correcta en "tiempo constante".
// Si comparáramos con ===, un atacante podría medir cuánto tarda la
// respuesta para adivinar la clave letra por letra. timingSafeEqual
// tarda siempre lo mismo. Comparamos los HASHES (siempre 32 bytes) para
// que timingSafeEqual no falle cuando las cadenas miden distinto.
function claveValida(recibida, hashCorrecto) {
  if (typeof recibida !== 'string' || recibida.length === 0) return false;
  return crypto.timingSafeEqual(sha256(recibida), hashCorrecto);
}

// ---------------------------------------------------------------------
// Lectura del cuerpo (body) de la petición
// ---------------------------------------------------------------------

// Lee el cuerpo completo como texto. Si supera LIMITE_CUERPO, responde 413.
// Nota: aunque el cuerpo sea demasiado grande lo seguimos "drenando"
// (leyendo y descartando) para que el cliente reciba bien el 413 en vez
// de un error de conexión. Si alguien manda algo enorme (> 1 MB) cortamos.
function leerCuerpo(req) {
  return new Promise((resolve, reject) => {
    const trozos = [];
    let recibidos = 0;
    let excedido = false;

    req.on('data', (trozo) => {
      recibidos += trozo.length;
      if (recibidos > LIMITE_CUERPO) {
        excedido = true;
        if (recibidos > 1024 * 1024) {
          req.destroy();
        }
        return; // no guardamos más datos
      }
      trozos.push(trozo);
    });
    req.on('end', () => {
      if (excedido) return reject(new ErrorHttp(413, 'cuerpo demasiado grande'));
      resolve(Buffer.concat(trozos).toString('utf8'));
    });
    req.on('error', reject);
    // Si cortamos la conexión (req.destroy) no llega 'end': cerramos la promesa.
    // (Si ya se resolvió antes, este reject no tiene efecto.)
    req.on('close', () => reject(new ErrorHttp(413, 'cuerpo demasiado grande')));
  });
}

// Lee el cuerpo y lo interpreta como JSON. No exigimos Content-Type:
// si el texto es un objeto JSON válido, lo aceptamos.
async function leerJson(req) {
  const texto = await leerCuerpo(req);
  let datos;
  try {
    datos = JSON.parse(texto);
  } catch {
    throw new ErrorHttp(400, 'cuerpo json invalido');
  }
  // Debe ser un objeto { ... } (no un array, ni null, ni un número).
  if (datos === null || typeof datos !== 'object' || Array.isArray(datos)) {
    throw new ErrorHttp(400, 'cuerpo json invalido');
  }
  return datos;
}

// ---------------------------------------------------------------------
// Validaciones
// ---------------------------------------------------------------------

// Lee ?codigo=N de la URL. Solo aceptamos dígitos (ej. "12").
// Rechazamos "abc", "0", "-3", "1.5", "12abc" y la ausencia del parámetro.
function leerCodigo(url) {
  const texto = url.searchParams.get('codigo');
  if (texto === null || !/^\d+$/.test(texto)) {
    throw new ErrorHttp(400, 'codigo invalido');
  }
  const codigo = Number(texto);
  if (!Number.isSafeInteger(codigo) || codigo <= 0) {
    throw new ErrorHttp(400, 'codigo invalido');
  }
  return codigo;
}

// Cuenta caracteres "reales" (Array.from separa bien emojis y acentos
// compuestos de 2 unidades UTF-16), igual que VARCHAR(n) en MySQL.
function largo(texto) {
  return Array.from(texto).length;
}

// Valida un texto: debe ser string; se recorta (trim) y debe medir 1..max.
function validarTexto(valor, max) {
  if (typeof valor !== 'string') return null;
  const limpio = valor.trim();
  if (largo(limpio) < 1 || largo(limpio) > max) return null;
  return limpio;
}

// Valida los datos de una canción recibidos en POST o PUT.
// - reproduccionesObligatorio = false en POST (por defecto 0), true en PUT.
// Devuelve un objeto limpio o lanza ErrorHttp 400 con el campo que falló.
// Los campos desconocidos simplemente se ignoran.
function validarCancion(datos, reproduccionesObligatorio) {
  const titulo = validarTexto(datos.titulo, 150);
  if (titulo === null) {
    throw new ErrorHttp(400, 'titulo invalido (1 a 150 caracteres)', { campo: 'titulo' });
  }

  const artista = validarTexto(datos.artista, 100);
  if (artista === null) {
    throw new ErrorHttp(400, 'artista invalido (1 a 100 caracteres)', { campo: 'artista' });
  }

  // El año máximo se calcula en cada petición (año actual + 1).
  const anioMax = new Date().getFullYear() + 1;
  const anio = datos.anio_publicacion;
  // Number.isInteger("1990") es false: un año enviado como texto se rechaza.
  if (!Number.isInteger(anio) || anio < 1900 || anio > anioMax) {
    throw new ErrorHttp(400, `anio_publicacion invalido (1900 a ${anioMax})`, {
      campo: 'anio_publicacion',
    });
  }

  let reproducciones = datos.reproducciones;
  if (reproducciones === undefined && !reproduccionesObligatorio) {
    reproducciones = 0; // en POST es opcional
  }
  if (!Number.isInteger(reproducciones) || reproducciones < 0 || reproducciones > MAX_INT) {
    throw new ErrorHttp(400, 'reproducciones invalido (entero >= 0)', { campo: 'reproducciones' });
  }

  return { titulo, artista, anio_publicacion: anio, reproducciones };
}

// ---------------------------------------------------------------------
// Ayudantes de base de datos
// ---------------------------------------------------------------------

// Ejecuta "trabajo(conexion)" dentro de una transacción.
// Si todo sale bien hace COMMIT; si algo falla hace ROLLBACK (deshace
// todo lo hecho en la transacción) y vuelve a lanzar el error.
// La conexión SIEMPRE se devuelve al pool con release().
async function enTransaccion(pool, trabajo) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const resultado = await trabajo(conn);
    await conn.commit();
    return resultado;
  } catch (e) {
    try {
      await conn.rollback();
    } catch (errRollback) {
      console.error('Fallo el rollback:', errRollback.message);
    }
    throw e;
  } finally {
    conn.release();
  }
}

// Busca el artista por nombre; si no existe lo crea. Devuelve su id.
// Truco de MySQL: si el nombre ya existe (UNIQUE), el ON DUPLICATE KEY
// hace LAST_INSERT_ID(id_artista), así insertId trae el id existente.
async function buscarOCrearArtista(conn, nombre) {
  const [r] = await conn.query(
    `INSERT INTO artistas (nombre) VALUES (?)
     ON DUPLICATE KEY UPDATE id_artista = LAST_INSERT_ID(id_artista)`,
    [nombre]
  );
  return r.insertId;
}

// Devuelve la canción con ese código (o null si no existe).
async function obtenerCancion(db, codigo) {
  const [rows] = await db.query(`${SELECT_CANCION} WHERE c.codigo_cancion = ?`, [codigo]);
  return rows.length ? rows[0] : null;
}

// Escapa % y _ para que se busquen como texto literal en un LIKE.
function escaparLike(texto) {
  return texto.replace(/[\\%_]/g, (c) => '\\' + c);
}

// ---------------------------------------------------------------------
// Manejadores de cada ruta
// ---------------------------------------------------------------------

// R1: GET /cancion?codigo=N
async function r1Buscar(ctx) {
  const codigo = leerCodigo(ctx.url);
  const cancion = await obtenerCancion(ctx.pool, codigo);
  if (!cancion) throw new ErrorHttp(404, 'cancion no encontrada');
  return [200, { ok: true, cancion }];
}

// R2: POST /cancion  (cuerpo JSON)
async function r2Agregar(ctx) {
  const datos = validarCancion(await leerJson(ctx.req), false);
  const cancion = await enTransaccion(ctx.pool, async (conn) => {
    const idArtista = await buscarOCrearArtista(conn, datos.artista);
    const [r] = await conn.query(
      `INSERT INTO canciones (titulo, id_artista, anio_publicacion, reproducciones)
       VALUES (?, ?, ?, ?)`,
      [datos.titulo, idArtista, datos.anio_publicacion, datos.reproducciones]
    );
    // Leemos la fila recién creada para devolverla tal como quedó guardada.
    return obtenerCancion(conn, r.insertId);
  });
  return [201, { ok: true, cancion }];
}

// R3: PUT /cancion?codigo=N  (cuerpo JSON con los 4 campos)
async function r3Actualizar(ctx) {
  const codigo = leerCodigo(ctx.url);
  const datos = validarCancion(await leerJson(ctx.req), true);
  const cancion = await enTransaccion(ctx.pool, async (conn) => {
    // Primero comprobamos que exista (FOR UPDATE la bloquea hasta el commit).
    // Así no creamos un artista nuevo si la canción no existe.
    const [existe] = await conn.query(
      'SELECT codigo_cancion FROM canciones WHERE codigo_cancion = ? FOR UPDATE',
      [codigo]
    );
    if (existe.length === 0) return null;

    const idArtista = await buscarOCrearArtista(conn, datos.artista);
    await conn.query(
      `UPDATE canciones
          SET titulo = ?, id_artista = ?, anio_publicacion = ?, reproducciones = ?
        WHERE codigo_cancion = ?`,
      [datos.titulo, idArtista, datos.anio_publicacion, datos.reproducciones, codigo]
    );
    return obtenerCancion(conn, codigo);
  });
  if (!cancion) throw new ErrorHttp(404, 'cancion no encontrada');
  return [200, { ok: true, cancion }];
}

// R4: DELETE /cancion?codigo=N  (borra solo la canción, nunca el artista)
async function r4Eliminar(ctx) {
  const codigo = leerCodigo(ctx.url);
  const [r] = await ctx.pool.query('DELETE FROM canciones WHERE codigo_cancion = ?', [codigo]);
  if (r.affectedRows === 0) throw new ErrorHttp(404, 'cancion no encontrada');
  return [200, { ok: true, mensaje: 'cancion eliminada', codigo }];
}

// GET /canciones[?artista=&titulo=&anio=]
// artista y titulo buscan "que contenga" (LIKE %texto%); anio es exacto.
// Los filtros vacíos se ignoran.
async function listarCanciones(ctx) {
  const condiciones = [];
  const valores = [];

  const artista = (ctx.url.searchParams.get('artista') || '').trim();
  if (artista) {
    condiciones.push('a.nombre LIKE ?');
    valores.push(`%${escaparLike(artista)}%`);
  }
  const titulo = (ctx.url.searchParams.get('titulo') || '').trim();
  if (titulo) {
    condiciones.push('c.titulo LIKE ?');
    valores.push(`%${escaparLike(titulo)}%`);
  }
  const anioTexto = (ctx.url.searchParams.get('anio') || '').trim();
  if (anioTexto) {
    if (!/^-?\d+$/.test(anioTexto) || !Number.isSafeInteger(Number(anioTexto))) {
      throw new ErrorHttp(400, 'anio invalido');
    }
    condiciones.push('c.anio_publicacion = ?');
    valores.push(Number(anioTexto));
  }

  // Solo concatenamos texto FIJO (las condiciones); los datos del usuario
  // van siempre como parámetros "?".
  const where = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';
  const [rows] = await ctx.pool.query(`${SELECT_CANCION} ${where} ORDER BY c.codigo_cancion`, valores);
  return [200, { ok: true, total: rows.length, canciones: rows }];
}

// Tabla de rutas protegidas: ruta -> { MÉTODO: manejador }
const RUTAS = {
  '/cancion': { GET: r1Buscar, POST: r2Agregar, PUT: r3Actualizar, DELETE: r4Eliminar },
  '/canciones': { GET: listarCanciones },
};

// Rutas públicas (sin API key): solo GET / y GET /health.
const RUTAS_PUBLICAS = new Set(['/', '/health']);

// ---------------------------------------------------------------------
// crearServidor: arma el servidor HTTP con todo lo anterior.
// ---------------------------------------------------------------------
function crearServidor({ pool, apiKey }) {
  if (typeof apiKey !== 'string' || apiKey.length < 24) {
    throw new Error('crearServidor necesita una apiKey de al menos 24 caracteres');
  }
  // Guardamos solo el hash de la clave correcta.
  const hashClave = sha256(apiKey);

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');

      // 1) Rutas públicas.
      if (req.method === 'GET' && RUTAS_PUBLICAS.has(url.pathname)) {
        return enviar(res, 200, { ok: true, mensaje: 'cancionbase responde' });
      }

      // 2) Todo lo demás exige la API key. Se revisa ANTES de leer el
      //    cuerpo o tocar la base de datos.
      if (!claveValida(req.headers['x-api-key'], hashClave)) {
        return enviar(res, 401, { ok: false, error: 'api key invalida o ausente' });
      }

      // 3) ¿Existe la ruta?
      const metodos = Object.hasOwn(RUTAS, url.pathname) ? RUTAS[url.pathname] : null;
      if (!metodos) {
        return enviar(res, 404, { ok: false, error: 'ruta no encontrada' });
      }

      // 4) ¿La ruta admite este método? Si no, 405 con la cabecera Allow.
      const manejador = Object.hasOwn(metodos, req.method) ? metodos[req.method] : null;
      if (!manejador) {
        return enviar(res, 405, { ok: false, error: 'metodo no permitido' }, {
          Allow: Object.keys(metodos).join(', '),
        });
      }

      // 5) Ejecutamos el manejador.
      const [status, cuerpo] = await manejador({ req, url, pool });
      return enviar(res, status, cuerpo);
    } catch (e) {
      if (e instanceof ErrorHttp) {
        return enviar(res, e.status, e.cuerpo);
      }
      // Error inesperado: lo registramos en el servidor (sin la clave)
      // pero al cliente SOLO le damos un mensaje genérico.
      console.error('Error interno:', e && e.code ? e.code : '', e && e.message ? e.message : e);
      if (!res.headersSent) {
        return enviar(res, 500, { ok: false, error: 'error de base de datos' });
      }
      res.end();
    }
  });
}

module.exports = { crearServidor, LIMITE_CUERPO };
