// =====================================================================
// Pruebas de INTEGRACIÓN contra un MySQL/MariaDB real.
//
// Necesitan estas variables (si falta PRUEBA_MYSQL_HOST se omiten):
//   PRUEBA_MYSQL_HOST, PRUEBA_MYSQL_PORT (3306), PRUEBA_MYSQL_USER (root),
//   PRUEBA_MYSQL_PASSWORD (vacía), PRUEBA_MYSQL_DATABASE (cancionbase_pruebas)
//
// ¡OJO! La base indicada se BORRA y se vuelve a crear. Por seguridad su
// nombre debe terminar en "_pruebas". Nunca apuntes esto a Railway.
// =====================================================================
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const { levantar } = require('./ayuda');

const HOST = process.env.PRUEBA_MYSQL_HOST;
const BASE_DATOS = process.env.PRUEBA_MYSQL_DATABASE || 'cancionbase_pruebas';
const config = {
  host: HOST,
  port: Number(process.env.PRUEBA_MYSQL_PORT || 3306),
  user: process.env.PRUEBA_MYSQL_USER || 'root',
  password: process.env.PRUEBA_MYSQL_PASSWORD || '',
  charset: 'utf8mb4',
};

const omitir = !HOST
  ? 'falta PRUEBA_MYSQL_HOST: no hay MySQL de pruebas configurado'
  : !/_pruebas$/.test(BASE_DATOS)
    ? 'PRUEBA_MYSQL_DATABASE debe terminar en "_pruebas" (se borra en cada ejecución)'
    : false;

const SQL_ESQUEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'cancionbase.sql'), 'utf8');

describe('integración con MySQL real', { skip: omitir }, () => {
  let admin; // conexión para preparar/limpiar la base
  let pool; // pool que usa el servidor
  let srv; // servidor de pruebas

  before(async () => {
    admin = await mysql.createConnection({ ...config, multipleStatements: true });
    await admin.query(`DROP DATABASE IF EXISTS \`${BASE_DATOS}\``);
    await admin.query(`CREATE DATABASE \`${BASE_DATOS}\` CHARACTER SET utf8mb4`);
    await admin.query(`USE \`${BASE_DATOS}\``);
    await admin.query(SQL_ESQUEMA);
    pool = mysql.createPool({ ...config, database: BASE_DATOS, connectionLimit: 5 });
    srv = await levantar(pool);
  });

  // Antes de CADA prueba dejamos la base exactamente con los datos de ejemplo.
  beforeEach(async () => {
    await admin.query(`
      SET FOREIGN_KEY_CHECKS = 0;
      TRUNCATE TABLE canciones;
      TRUNCATE TABLE artistas;
      SET FOREIGN_KEY_CHECKS = 1;
      ${SQL_ESQUEMA}`);
  });

  after(async () => {
    await srv?.cerrar();
    await pool?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS \`${BASE_DATOS}\``);
      await admin.end();
    }
  });

  // Ayudantes para mirar la base directamente.
  async function contarArtistas(nombre) {
    const [r] = await admin.query('SELECT COUNT(*) AS n FROM artistas WHERE nombre = ?', [nombre]);
    return r[0].n;
  }
  async function totalArtistas() {
    const [r] = await admin.query('SELECT COUNT(*) AS n FROM artistas');
    return r[0].n;
  }

  // ------------------------------------------------------------- R1
  describe('R1: GET /cancion', () => {
    test('existe -> 200 con los 5 campos', async () => {
      const r = await srv.pedir('/cancion?codigo=1');
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, {
        ok: true,
        cancion: {
          codigo_cancion: 1,
          titulo: 'De música ligera',
          artista: 'Soda Stereo',
          anio_publicacion: 1990,
          reproducciones: 1500000,
        },
      });
      assert.equal(r.headers.get('cache-control'), 'no-store');
    });

    test('no existe -> 404', async () => {
      const r = await srv.pedir('/cancion?codigo=9999');
      assert.equal(r.status, 404);
      assert.deepEqual(r.json, { ok: false, error: 'cancion no encontrada' });
    });

    test('codigo abc, 0, -3 o ausente -> 400', async () => {
      for (const q of ['?codigo=abc', '?codigo=0', '?codigo=-3', '']) {
        const r = await srv.pedir('/cancion' + q);
        assert.equal(r.status, 400, q);
        assert.equal(r.json.error, 'codigo invalido');
      }
    });
  });

  // ------------------------------------------------------- listado
  describe('GET /canciones', () => {
    const titulos = (r) => r.json.canciones.map((c) => c.titulo);

    test('sin filtros -> las 3 canciones', async () => {
      const r = await srv.pedir('/canciones');
      assert.equal(r.status, 200);
      assert.equal(r.json.ok, true);
      assert.equal(r.json.total, 3);
      assert.deepEqual(titulos(r), ['De música ligera', 'Persiana americana', 'Eres']);
      assert.deepEqual(Object.keys(r.json.canciones[0]).sort(), [
        'anio_publicacion', 'artista', 'codigo_cancion', 'reproducciones', 'titulo',
      ]);
    });

    test('filtro por artista (parcial, sin distinguir mayúsculas)', async () => {
      const r = await srv.pedir('/canciones?artista=soda');
      assert.equal(r.json.total, 2);
      assert.deepEqual(titulos(r), ['De música ligera', 'Persiana americana']);
    });

    test('filtro por título', async () => {
      const r = await srv.pedir('/canciones?titulo=' + encodeURIComponent('música'));
      assert.equal(r.json.total, 1);
      assert.equal(r.json.canciones[0].codigo_cancion, 1);
    });

    test('filtro por año', async () => {
      const r = await srv.pedir('/canciones?anio=2003');
      assert.equal(r.json.total, 1);
      assert.equal(r.json.canciones[0].titulo, 'Eres');
    });

    test('filtros combinados', async () => {
      let r = await srv.pedir('/canciones?artista=Soda&anio=1986');
      assert.deepEqual(titulos(r), ['Persiana americana']);
      r = await srv.pedir('/canciones?artista=Soda&titulo=ligera&anio=1990');
      assert.deepEqual(titulos(r), ['De música ligera']);
    });

    test('anio=abc -> 400', async () => {
      const r = await srv.pedir('/canciones?anio=abc');
      assert.equal(r.status, 400);
      assert.deepEqual(r.json, { ok: false, error: 'anio invalido' });
    });

    test('sin resultados -> total 0 y lista vacía', async () => {
      const r = await srv.pedir('/canciones?artista=NoExisteNadie');
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, { ok: true, total: 0, canciones: [] });
    });

    test('% y _ se buscan como texto literal', async () => {
      const r = await srv.pedir('/canciones?titulo=' + encodeURIComponent('%'));
      assert.equal(r.json.total, 0);
    });
  });

  // ------------------------------------------------------------- R2
  describe('R2: POST /cancion', () => {
    test('artista existente: no lo duplica', async () => {
      const antes = await totalArtistas();
      const r = await srv.pedir('/cancion', {
        metodo: 'POST',
        cuerpo: { titulo: '  Cuando pase el temblor  ', artista: 'Soda Stereo', anio_publicacion: 1985, reproducciones: 700 },
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.ok, true);
      assert.deepEqual(r.json.cancion, {
        codigo_cancion: 4,
        titulo: 'Cuando pase el temblor', // con trim
        artista: 'Soda Stereo',
        anio_publicacion: 1985,
        reproducciones: 700,
      });
      assert.equal(await totalArtistas(), antes);
      assert.equal(await contarArtistas('Soda Stereo'), 1);
    });

    test('artista nuevo: lo crea; reproducciones ausente -> 0; consultable con R1', async () => {
      const r = await srv.pedir('/cancion', {
        metodo: 'POST',
        cuerpo: { titulo: 'Labios compartidos', artista: 'Maná', anio_publicacion: 2011, extra: 'se ignora' },
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.cancion.reproducciones, 0);
      assert.equal(r.json.cancion.artista, 'Maná');
      assert.equal(await contarArtistas('Maná'), 1);
      assert.ok(!('extra' in r.json.cancion));

      const r1 = await srv.pedir(`/cancion?codigo=${r.json.cancion.codigo_cancion}`);
      assert.equal(r1.status, 200);
      assert.deepEqual(r1.json.cancion, r.json.cancion);
    });

    test('acepta JSON aunque el Content-Type no sea application/json', async () => {
      // (La prueba sin Content-Type en absoluto está en unitarias.test.js.)
      const r = await srv.pedir('/cancion', {
        metodo: 'POST',
        cuerpo: JSON.stringify({ titulo: 'Sin tipo', artista: 'Soda Stereo', anio_publicacion: 2000 }),
        cabeceras: { 'Content-Type': 'text/plain' },
      });
      assert.equal(r.status, 201);
    });

    test('validaciones -> 400 y no se crea nada', async () => {
      const malos = [
        { titulo: '', artista: 'X', anio_publicacion: 2000 },
        { titulo: 'a'.repeat(151), artista: 'X', anio_publicacion: 2000 },
        { titulo: 'T', artista: '', anio_publicacion: 2000 },
        { titulo: 'T', artista: 'X', anio_publicacion: '2000' },
        { titulo: 'T', artista: 'X', anio_publicacion: 1800 },
        { titulo: 'T', artista: 'X', anio_publicacion: 2000, reproducciones: -5 },
        { titulo: 'T', artista: 'X', anio_publicacion: 2000, reproducciones: 2.5 },
      ];
      for (const cuerpo of malos) {
        const r = await srv.pedir('/cancion', { metodo: 'POST', cuerpo });
        assert.equal(r.status, 400, JSON.stringify(cuerpo).slice(0, 60));
        assert.ok(r.json.campo);
      }
      const r = await srv.pedir('/cancion', { metodo: 'POST', cuerpo: '{"titulo": ' });
      assert.equal(r.status, 400);
      assert.equal(r.json.error, 'cuerpo json invalido');

      const grande = await srv.pedir('/cancion', {
        metodo: 'POST',
        cuerpo: { titulo: 'T', artista: 'X', anio_publicacion: 2000, r: 'x'.repeat(10 * 1024) },
      });
      assert.equal(grande.status, 413);

      const listado = await srv.pedir('/canciones');
      assert.equal(listado.json.total, 3);
      assert.equal(await contarArtistas('X'), 0);
    });

    test('título de exactamente 150 caracteres (con acentos) se acepta', async () => {
      const titulo = 'á'.repeat(150);
      const r = await srv.pedir('/cancion', {
        metodo: 'POST',
        cuerpo: { titulo, artista: 'Soda Stereo', anio_publicacion: new Date().getFullYear() + 1 },
      });
      assert.equal(r.status, 201);
      assert.equal(r.json.cancion.titulo, titulo);
    });
  });

  // ------------------------------------------------------------- R3
  describe('R3: PUT /cancion', () => {
    test('actualiza todos los campos y R1 lo refleja', async () => {
      const cuerpo = { titulo: 'Música ligera (en vivo)', artista: 'Soda Stereo', anio_publicacion: 1997, reproducciones: 42 };
      const r = await srv.pedir('/cancion?codigo=1', { metodo: 'PUT', cuerpo });
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, { ok: true, cancion: { codigo_cancion: 1, ...cuerpo } });

      const r1 = await srv.pedir('/cancion?codigo=1');
      assert.deepEqual(r1.json.cancion, { codigo_cancion: 1, ...cuerpo });
    });

    test('cambia de artista (crea el nuevo, conserva el anterior)', async () => {
      const r = await srv.pedir('/cancion?codigo=3', {
        metodo: 'PUT',
        cuerpo: { titulo: 'Eres', artista: 'Artista Nuevo', anio_publicacion: 2003, reproducciones: 1 },
      });
      assert.equal(r.status, 200);
      assert.equal(r.json.cancion.artista, 'Artista Nuevo');
      assert.equal(await contarArtistas('Artista Nuevo'), 1);
      assert.equal(await contarArtistas('Café Tacvba'), 1); // el anterior sigue

      // Cambiar a un artista que ya existe no lo duplica.
      const antes = await totalArtistas();
      const r2 = await srv.pedir('/cancion?codigo=3', {
        metodo: 'PUT',
        cuerpo: { titulo: 'Eres', artista: 'Soda Stereo', anio_publicacion: 2003, reproducciones: 1 },
      });
      assert.equal(r2.json.cancion.artista, 'Soda Stereo');
      assert.equal(await totalArtistas(), antes);
    });

    test('código inexistente -> 404 y no crea el artista', async () => {
      const r = await srv.pedir('/cancion?codigo=9999', {
        metodo: 'PUT',
        cuerpo: { titulo: 'T', artista: 'Fantasma', anio_publicacion: 2000, reproducciones: 0 },
      });
      assert.equal(r.status, 404);
      assert.deepEqual(r.json, { ok: false, error: 'cancion no encontrada' });
      assert.equal(await contarArtistas('Fantasma'), 0);
    });

    test('validaciones -> 400 y no cambia nada', async () => {
      const casos = [
        { titulo: '', artista: 'X', anio_publicacion: 2000, reproducciones: 0 },
        { titulo: 'T', artista: 'X', anio_publicacion: 2000 }, // falta reproducciones
        { titulo: 'T', artista: 'X', anio_publicacion: 'dos mil', reproducciones: 0 },
      ];
      for (const cuerpo of casos) {
        const r = await srv.pedir('/cancion?codigo=1', { metodo: 'PUT', cuerpo });
        assert.equal(r.status, 400);
      }
      const r = await srv.pedir('/cancion?codigo=abc', { metodo: 'PUT', cuerpo: casos[0] });
      assert.equal(r.json.error, 'codigo invalido');

      const r1 = await srv.pedir('/cancion?codigo=1');
      assert.equal(r1.json.cancion.titulo, 'De música ligera');
    });
  });

  // ------------------------------------------------------------- R4
  describe('R4: DELETE /cancion', () => {
    test('elimina; R1 posterior 404; segundo DELETE 404; artista se conserva', async () => {
      const r = await srv.pedir('/cancion?codigo=3', { metodo: 'DELETE' });
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, { ok: true, mensaje: 'cancion eliminada', codigo: 3 });

      assert.equal((await srv.pedir('/cancion?codigo=3')).status, 404);

      const otra = await srv.pedir('/cancion?codigo=3', { metodo: 'DELETE' });
      assert.equal(otra.status, 404);
      assert.equal(otra.json.error, 'cancion no encontrada');

      // Café Tacvba quedó sin canciones, pero NO se borra.
      assert.equal(await contarArtistas('Café Tacvba'), 1);
    });

    test('codigo inválido -> 400', async () => {
      for (const q of ['?codigo=abc', '?codigo=0', '?codigo=-3', '']) {
        const r = await srv.pedir('/cancion' + q, { metodo: 'DELETE' });
        assert.equal(r.status, 400);
        assert.equal(r.json.error, 'codigo invalido');
      }
      assert.equal((await srv.pedir('/canciones')).json.total, 3);
    });
  });

  // ----------------------------------------------------- transacción
  describe('transacción', () => {
    test('si falla el INSERT de la canción, no queda un artista huérfano', async () => {
      // Envolvemos el pool real: las conexiones son reales, pero el
      // INSERT en canciones falla a propósito.
      const poolTrampa = {
        query: (...a) => pool.query(...a),
        getConnection: async () => {
          const conn = await pool.getConnection();
          return new Proxy(conn, {
            get(obj, prop) {
              if (prop === 'query') {
                return async (sql, valores) => {
                  if (/INSERT INTO canciones/.test(sql)) throw new Error('fallo simulado del INSERT');
                  return obj.query(sql, valores);
                };
              }
              const v = obj[prop];
              return typeof v === 'function' ? v.bind(obj) : v;
            },
          });
        },
      };
      const errorOriginal = console.error;
      console.error = () => {};
      const trampa = await levantar(poolTrampa);
      try {
        const r = await trampa.pedir('/cancion', {
          metodo: 'POST',
          cuerpo: { titulo: 'No debe quedar', artista: 'Artista Huérfano', anio_publicacion: 2000 },
        });
        assert.equal(r.status, 500);
        assert.deepEqual(r.json, { ok: false, error: 'error de base de datos' });
      } finally {
        console.error = errorOriginal;
        await trampa.cerrar();
      }
      assert.equal(await contarArtistas('Artista Huérfano'), 0);
      assert.equal((await srv.pedir('/canciones')).json.total, 3);
    });
  });
});
