-- =====================================================================
-- cancionbase: esquema de la base de datos + 3 canciones de ejemplo.
-- Se puede ejecutar varias veces sin duplicar datos (IF NOT EXISTS e
-- INSERT IGNORE). Ejecuta este archivo dentro de la base que quieras usar.
-- =====================================================================

CREATE TABLE IF NOT EXISTS artistas (
  id_artista INT AUTO_INCREMENT PRIMARY KEY,
  nombre     VARCHAR(100) NOT NULL UNIQUE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS canciones (
  codigo_cancion   INT AUTO_INCREMENT PRIMARY KEY,
  titulo           VARCHAR(150) NOT NULL,
  id_artista       INT NOT NULL,
  anio_publicacion SMALLINT NOT NULL,
  reproducciones   INT NOT NULL DEFAULT 0,
  CONSTRAINT fk_cancion_artista FOREIGN KEY (id_artista) REFERENCES artistas(id_artista)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Datos de ejemplo (2 artistas, 3 canciones).
INSERT IGNORE INTO artistas (id_artista, nombre) VALUES
  (1, 'Soda Stereo'),
  (2, 'Café Tacvba');

INSERT IGNORE INTO canciones (codigo_cancion, titulo, id_artista, anio_publicacion, reproducciones) VALUES
  (1, 'De música ligera',   1, 1990, 1500000),
  (2, 'Persiana americana', 1, 1986,  900000),
  (3, 'Eres',               2, 2003, 1200000);
