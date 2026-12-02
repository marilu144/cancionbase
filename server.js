// =====================================================================
// cancionbase: punto de entrada (lo ejecuta `npm start` en Railway).
//
// Aquí solo: 1) leemos variables de entorno, 2) validamos API_KEY,
// 3) creamos el pool de MySQL y 4) ponemos el servidor a escuchar.
// Toda la lógica de rutas está en src/servidor.js.
// =====================================================================
const mysql = require('mysql2/promise');
const { crearServidor } = require('./src/servidor');

// La API key es obligatoria. Sin ella (o si es demasiado corta) NO
// arrancamos: es más seguro fallar que quedar con la API abierta.
const apiKey = process.env.API_KEY;
if (!apiKey || apiKey.length < 24) {
  console.error(
    'ERROR: falta la variable de entorno API_KEY o tiene menos de 24 caracteres.\n' +
      'Genera una con:  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"\n' +
      'y configúrala en Railway (servicio de la API -> Variables) o en tu archivo .env.'
  );
  process.exit(1);
}

// Railway inyecta estas variables cuando referencias el servicio MySQL.
const pool = mysql.createPool({
  host: process.env.MYSQLHOST,
  port: Number(process.env.MYSQLPORT || 3306),
  user: process.env.MYSQLUSER,
  password: process.env.MYSQLPASSWORD,
  database: process.env.MYSQLDATABASE,
  connectionLimit: 5,
  charset: 'utf8mb4',
});

const servidor = crearServidor({ pool, apiKey });
const puerto = process.env.PORT || 3000;
servidor.listen(puerto, '0.0.0.0', () => console.log(`API lista en el puerto ${puerto}`));
