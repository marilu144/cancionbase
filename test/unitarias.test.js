// =====================================================================
// Pruebas que NO necesitan MySQL: autenticación, rutas, métodos,
// validaciones, límite de tamaño y errores internos.
// Usamos "pools falsos" para controlar qué hace la base.
// =====================================================================
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { crearServidor } = require('../src/servidor');
const { CLAVE_PRUEBA, levantar } = require('./ayuda');

// Pool que FALLA si alguien lo usa. Sirve para comprobar que ciertas
// respuestas (401, 400, 413...) se dan sin tocar la base.
function poolIntocable() {
  const fallar = () => {
    throw new Error('la base NO debía usarse en esta prueba');
  };
  return { query: fallar, getConnection: fallar };
}

// Pool que simula una base caída, con un mensaje "secreto" que nunca
// debe llegar al cliente.
function poolRoto() {
  const err = new Error('ECONNREFUSED 10.0.0.5:3306 usuario=root DETALLE_SECRETO');
  err.code = 'ECONNREFUSED';
  return {
    query: async () => {
      throw err;
    },
    getConnection: async () => {
      throw err;
    },
  };
}

// Pool mínimo que responde listas vacías (para probar que la clave correcta pasa).
function poolVacio() {
  return { query: async () => [[]], getConnection: async () => assert.fail('no se esperaba') };
}

describe('crearServidor', () => {
  test('exige una apiKey de al menos 24 caracteres', () => {
    assert.throws(() => crearServidor({ pool: poolVacio(), apiKey: 'corta' }));
    assert.throws(() => crearServidor({ pool: poolVacio() }));
  });
});

describe('autenticación con API key', () => {
  let srv;
  before(async () => (srv = await levantar(poolIntocable())));
  after(() => srv.cerrar());

  test('GET / y GET /health son públicas (sin clave)', async () => {
    for (const ruta of ['/', '/health']) {
      const r = await srv.pedir(ruta, { clave: null });
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, { ok: true, mensaje: 'cancionbase responde' });
      assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.equal(r.headers.get('cache-control'), 'no-store');
    }
  });

  test('sin cabecera X-API-Key -> 401', async () => {
    const r = await srv.pedir('/cancion?codigo=1', { clave: null });
    assert.equal(r.status, 401);
    assert.deepEqual(r.json, { ok: false, error: 'api key invalida o ausente' });
    assert.equal(r.headers.get('cache-control'), 'no-store');
  });

  test('clave incorrecta (misma y distinta longitud) -> 401', async () => {
    const mismaLongitud = 'x'.repeat(CLAVE_PRUEBA.length);
    for (const clave of ['otra', mismaLongitud, CLAVE_PRUEBA + 'x', '']) {
      const r = await srv.pedir('/canciones', { clave });
      assert.equal(r.status, 401, `clave "${clave.length} chars"`);
      assert.equal(r.json.error, 'api key invalida o ausente');
    }
  });

  test('la respuesta 401 no incluye la clave', async () => {
    const r = await srv.pedir('/canciones', { clave: 'mala' });
    assert.ok(!r.texto.includes(CLAVE_PRUEBA));
  });

  test('rutas desconocidas y métodos raros también piden clave', async () => {
    assert.equal((await srv.pedir('/no-existe', { clave: null })).status, 401);
    assert.equal((await srv.pedir('/health', { metodo: 'POST', clave: null })).status, 401);
  });

  test('el 401 ocurre ANTES de leer el cuerpo o tocar la base', async () => {
    // JSON roto: si leyera el cuerpo daría 400; debe dar 401.
    let r = await srv.pedir('/cancion', { metodo: 'POST', clave: null, cuerpo: '{roto' });
    assert.equal(r.status, 401);
    // Cuerpo gigante: si lo leyera daría 413; debe dar 401.
    r = await srv.pedir('/cancion', { metodo: 'POST', clave: 'mala', cuerpo: 'a'.repeat(20000) });
    assert.equal(r.status, 401);
    // PUT y DELETE sin clave tampoco tocan la base (el pool intocable lanzaría 500).
    r = await srv.pedir('/cancion?codigo=1', { metodo: 'PUT', clave: null, cuerpo: {} });
    assert.equal(r.status, 401);
    r = await srv.pedir('/cancion?codigo=1', { metodo: 'DELETE', clave: null });
    assert.equal(r.status, 401);
  });
});

describe('clave correcta', () => {
  let srv;
  before(async () => (srv = await levantar(poolVacio())));
  after(() => srv.cerrar());

  test('con la clave correcta la petición pasa', async () => {
    const r = await srv.pedir('/canciones');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, total: 0, canciones: [] });
    assert.equal(r.headers.get('cache-control'), 'no-store');
  });
});

describe('rutas y métodos', () => {
  let srv;
  before(async () => (srv = await levantar(poolIntocable())));
  after(() => srv.cerrar());

  test('PATCH /cancion -> 405 con cabecera Allow', async () => {
    const r = await srv.pedir('/cancion?codigo=1', { metodo: 'PATCH', cuerpo: {} });
    assert.equal(r.status, 405);
    assert.deepEqual(r.json, { ok: false, error: 'metodo no permitido' });
    assert.equal(r.headers.get('allow'), 'GET, POST, PUT, DELETE');
  });

  test('POST /canciones -> 405 con Allow: GET', async () => {
    const r = await srv.pedir('/canciones', { metodo: 'POST', cuerpo: {} });
    assert.equal(r.status, 405);
    assert.equal(r.json.error, 'metodo no permitido');
    assert.equal(r.headers.get('allow'), 'GET');
  });

  test('ruta inexistente -> 404', async () => {
    const r = await srv.pedir('/no-existe');
    assert.equal(r.status, 404);
    assert.deepEqual(r.json, { ok: false, error: 'ruta no encontrada' });
  });
});

describe('validaciones (se rechazan sin tocar la base)', () => {
  let srv;
  before(async () => (srv = await levantar(poolIntocable())));
  after(() => srv.cerrar());

  const valida = { titulo: 'Algo', artista: 'Alguien', anio_publicacion: 2000, reproducciones: 5 };
  const anioMax = new Date().getFullYear() + 1;

  test('codigo inválido en R1, R3 y R4 -> 400', async () => {
    for (const q of ['?codigo=abc', '?codigo=0', '?codigo=-3', '', '?codigo=', '?codigo=1.5', '?codigo=12abc']) {
      for (const metodo of ['GET', 'PUT', 'DELETE']) {
        const cuerpo = metodo === 'PUT' ? valida : undefined;
        const r = await srv.pedir('/cancion' + q, { metodo, cuerpo });
        assert.equal(r.status, 400, `${metodo} ${q}`);
        assert.deepEqual(r.json, { ok: false, error: 'codigo invalido' });
      }
    }
  });

  test('filtro anio no entero -> 400', async () => {
    for (const anio of ['abc', '19.5', '2000x']) {
      const r = await srv.pedir('/canciones?anio=' + anio);
      assert.equal(r.status, 400);
      assert.deepEqual(r.json, { ok: false, error: 'anio invalido' });
    }
  });

  test('JSON roto o que no es objeto -> 400 cuerpo json invalido', async () => {
    for (const cuerpo of ['{roto', '', '[]', 'null', '42', '"texto"']) {
      for (const [metodo, ruta] of [['POST', '/cancion'], ['PUT', '/cancion?codigo=1']]) {
        const r = await srv.pedir(ruta, { metodo, cuerpo });
        assert.equal(r.status, 400, `${metodo} ${JSON.stringify(cuerpo)}`);
        assert.deepEqual(r.json, { ok: false, error: 'cuerpo json invalido' });
      }
    }
  });

  // Casos: [descripción, cambios sobre "valida", campo esperado, texto esperado]
  const casos = [
    ['título vacío', { titulo: '   ' }, 'titulo', 'titulo invalido (1 a 150 caracteres)'],
    ['título de 151', { titulo: 'a'.repeat(151) }, 'titulo', 'titulo invalido (1 a 150 caracteres)'],
    ['título no texto', { titulo: 123 }, 'titulo', 'titulo invalido (1 a 150 caracteres)'],
    ['título ausente', { titulo: undefined }, 'titulo', 'titulo invalido (1 a 150 caracteres)'],
    ['artista vacío', { artista: '' }, 'artista', 'artista invalido (1 a 100 caracteres)'],
    ['artista de 101', { artista: 'b'.repeat(101) }, 'artista', 'artista invalido (1 a 100 caracteres)'],
    ['año como texto', { anio_publicacion: '1990' }, 'anio_publicacion', `anio_publicacion invalido (1900 a ${anioMax})`],
    ['año 1899', { anio_publicacion: 1899 }, 'anio_publicacion', `anio_publicacion invalido (1900 a ${anioMax})`],
    ['año futuro', { anio_publicacion: anioMax + 1 }, 'anio_publicacion', `anio_publicacion invalido (1900 a ${anioMax})`],
    ['año decimal', { anio_publicacion: 1990.5 }, 'anio_publicacion', `anio_publicacion invalido (1900 a ${anioMax})`],
    ['reproducciones negativas', { reproducciones: -1 }, 'reproducciones', 'reproducciones invalido (entero >= 0)'],
    ['reproducciones decimales', { reproducciones: 1.5 }, 'reproducciones', 'reproducciones invalido (entero >= 0)'],
    ['reproducciones texto', { reproducciones: '10' }, 'reproducciones', 'reproducciones invalido (entero >= 0)'],
    ['reproducciones > INT', { reproducciones: 2147483648 }, 'reproducciones', 'reproducciones invalido (entero >= 0)'],
  ];

  for (const [desc, cambios, campo, error] of casos) {
    test(`POST y PUT: ${desc} -> 400 campo ${campo}`, async () => {
      const cuerpo = { ...valida, ...cambios };
      for (const [metodo, ruta] of [['POST', '/cancion'], ['PUT', '/cancion?codigo=1']]) {
        const r = await srv.pedir(ruta, { metodo, cuerpo });
        assert.equal(r.status, 400, metodo);
        assert.deepEqual(r.json, { ok: false, error, campo });
      }
    });
  }

  test('PUT sin reproducciones -> 400 (es obligatorio en PUT)', async () => {
    const { reproducciones, ...sinRepro } = valida;
    const r = await srv.pedir('/cancion?codigo=1', { metodo: 'PUT', cuerpo: sinRepro });
    assert.equal(r.status, 400);
    assert.equal(r.json.campo, 'reproducciones');
  });

  test('cuerpo de más de 10 KB -> 413', async () => {
    const cuerpo = { ...valida, relleno: 'x'.repeat(11 * 1024) };
    for (const [metodo, ruta] of [['POST', '/cancion'], ['PUT', '/cancion?codigo=1']]) {
      const r = await srv.pedir(ruta, { metodo, cuerpo });
      assert.equal(r.status, 413);
      assert.deepEqual(r.json, { ok: false, error: 'cuerpo demasiado grande' });
    }
  });
});

describe('cuerpo sin Content-Type', () => {
  // Con http.request podemos mandar un cuerpo SIN cabecera Content-Type
  // (fetch siempre pone una). La validación debe llegar a ejecutarse,
  // o sea, el cuerpo se interpretó como JSON.
  const http = require('node:http');
  let srv;
  before(async () => (srv = await levantar(poolIntocable())));
  after(() => srv.cerrar());

  test('se interpreta como JSON igualmente', async () => {
    const cuerpo = JSON.stringify({ titulo: '', artista: 'X', anio_publicacion: 2000 });
    const respuesta = await new Promise((resolve, reject) => {
      const req = http.request(srv.base + '/cancion', {
        method: 'POST',
        headers: { 'X-API-Key': CLAVE_PRUEBA, 'Content-Length': Buffer.byteLength(cuerpo) },
      }, (res) => {
        let texto = '';
        res.on('data', (t) => (texto += t));
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(texto) }));
      });
      req.on('error', reject);
      req.end(cuerpo);
    });
    // Llegó a validar el título => el JSON se leyó bien.
    assert.equal(respuesta.status, 400);
    assert.equal(respuesta.json.campo, 'titulo');
  });
});

describe('errores internos', () => {
  let srv;
  const errorOriginal = console.error;
  before(async () => {
    console.error = () => {}; // silenciamos el log esperado del error
    srv = await levantar(poolRoto());
  });
  after(async () => {
    console.error = errorOriginal;
    await srv.cerrar();
  });

  test('si la base falla -> 500 genérico, sin detalles internos', async () => {
    const valida = { titulo: 'A', artista: 'B', anio_publicacion: 2000, reproducciones: 1 };
    const peticiones = [
      ['GET', '/cancion?codigo=1'],
      ['GET', '/canciones'],
      ['POST', '/cancion', valida],
      ['PUT', '/cancion?codigo=1', valida],
      ['DELETE', '/cancion?codigo=1'],
    ];
    for (const [metodo, ruta, cuerpo] of peticiones) {
      const r = await srv.pedir(ruta, { metodo, cuerpo });
      assert.equal(r.status, 500, `${metodo} ${ruta}`);
      assert.deepEqual(r.json, { ok: false, error: 'error de base de datos' });
      assert.ok(!r.texto.includes('SECRETO'));
      assert.ok(!r.texto.includes('ECONNREFUSED'));
    }
  });
});
