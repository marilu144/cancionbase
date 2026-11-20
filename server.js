// API de cancionbase: GET /cancion?codigo=1  ->  JSON con la canción y su artista
const http = require('http');
const mysql = require('mysql2/promise');

// Railway inyecta estas variables cuando referencias el servicio MySQL
const pool = mysql.createPool({
  host: process.env.MYSQLHOST,
  port: Number(process.env.MYSQLPORT || 3306),
  user: process.env.MYSQLUSER,
  password: process.env.MYSQLPASSWORD,
  database: process.env.MYSQLDATABASE,
  connectionLimit: 5,
});

function enviar(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/' || url.pathname === '/health') {
    return enviar(res, 200, { ok: true, mensaje: 'cancionbase responde' });
  }

  if (url.pathname === '/cancion') {
    const codigo = parseInt(url.searchParams.get('codigo'), 10);
    if (!Number.isInteger(codigo) || codigo <= 0) {
      return enviar(res, 400, { ok: false, error: 'codigo invalido' });
    }
    try {
      const [rows] = await pool.query(
        `SELECT c.codigo_cancion, c.titulo, a.nombre AS artista,
                c.anio_publicacion, c.reproducciones
           FROM canciones c
           JOIN artistas a ON a.id_artista = c.id_artista
          WHERE c.codigo_cancion = ?`,
        [codigo]
      );
      if (rows.length === 0) {
        return enviar(res, 404, { ok: false, error: 'cancion no encontrada' });
      }
      return enviar(res, 200, { ok: true, cancion: rows[0] });
    } catch (e) {
      console.error(e);
      return enviar(res, 500, { ok: false, error: 'error de base de datos' });
    }
  }

  enviar(res, 404, { ok: false, error: 'ruta no encontrada' });
});

server.listen(process.env.PORT || 3000, '0.0.0.0', () => console.log('API lista'));