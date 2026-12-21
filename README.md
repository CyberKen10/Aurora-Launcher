# Aurora Launcher

Launcher de juegos para **Windows** con interfaz a pantalla completa estilo consola:
le das la carpeta donde tienes tus juegos y te los muestra en una fila con sus
portadas o iconos, fondo animado del juego seleccionado, botón **Jugar**, y al
abrir un juego hace la animación de entrada, enseña la imagen del juego como
pantalla de carga y después se aparta suavemente para dejar paso al juego.

![Inicio](docs/inicio.png)

| Información del juego | |
|---|---|
| ![Información del juego](docs/info-juego.png) | |

| Pantalla de carga | Biblioteca |
|---|---|
| ![Carga](docs/carga.png) | ![Biblioteca](docs/biblioteca.png) |
| **Centro de control** | **Música y sonidos** |
| ![Centro de control](docs/centro-control.png) | ![Ajustes](docs/ajustes.png) |

> Las capturas son del modo demo, con juegos y arte inventados.

## Descargar

Cada cambio que se sube a `main` se compila solo y se publica en
[**Releases → Última versión**](../../releases/latest):

- `Aurora.Launcher.Setup.x.y.z.exe`: instalador.
- `Aurora.Launcher.x.y.z.exe`: versión portable (no necesita instalación).

## Qué hace

- **Inicio estilo consola**: fila horizontal con los juegos más recientes; el
  seleccionado se agranda con borde luminoso y su nombre al lado; el fondo
  cambia con un fundido y un zoom lento a la imagen del juego.
- **Lanzamiento con animación**: la interfaz se desvanece, el fondo se acerca,
  aparece la imagen del juego a pantalla completa con su logo y un indicador de
  carga, y luego funde a negro y el launcher se minimiza.
- **Vuelta al inicio**: al cerrar el juego, el launcher vuelve al frente con
  una animación y el juego pasa a ser el primero de la fila.
- **Biblioteca** con todos los juegos y búsqueda (empieza a escribir en el inicio).
- **Mando, teclado y ratón**: mandos de Xbox y PlayStation (Gamepad API),
  flechas, Enter, Esc y Tab.
- **Fondo animado del sistema**: azul profundo con cintas de luz y partículas
  flotando. Se ve en la biblioteca y en los juegos sin imagen (teñido con el
  color de su icono).
- **Animaciones**: arranque con partículas que forman un anillo de luz,
  casillas que se agrandan con rebote, fondo que se desliza en la dirección en
  la que te mueves, destello al pulsar Jugar, centro de control que sube desde
  abajo y difumina el inicio.
- **Información de cada juego** (baja desde *Jugar* y la página sube, como el
  panel de juego de la consola): descripción, géneros, fecha de lanzamiento,
  desarrollador y editor, **clasificación por edad (PEGI/ESRB)**,
  **valoración de los jugadores** en estrellas con el número de reseñas,
  **Metascore**, **capturas** (se abren a pantalla completa), tiempo jugado,
  última partida y **tu propia valoración** de 0 a 5 estrellas.
- **Centro de control** (F1, tecla Inicio o botón central del mando): Inicio,
  Biblioteca, música (pausar / siguiente), Ajustes, Minimizar y Salir.
- **Música del menú**: ambiente integrado (música generativa propia: pads
  suaves, bajo y campanillas con eco, nunca suena igual), **tu propia música**
  (una canción o una carpeta, en aleatorio) o nada. Se apaga con un fundido al
  abrir un juego y vuelve al regresar al inicio.
- **Sonidos de interfaz** suaves con eco, cada uno **sustituible por el tuyo**.
- **Menú de opciones** por juego: cambiar portada, cambiar fondo, renombrar,
  abrir ubicación y ocultar.

## Qué juegos detecta

Añade una o varias carpetas en *Ajustes → Añadir carpeta*. Reconoce:

1. **Carpetas de juegos**: cada subcarpeta con un `.exe` dentro es un juego.
   Elige el ejecutable con más pinta de ser el juego (descarta desinstaladores,
   redistribuibles, crash handlers, anti-cheat…).
2. **Accesos directos** (`.lnk`) y **accesos de Internet** (`.url`, como los
   que crean Steam y Epic en el escritorio) sueltos en la carpeta.
3. **Bibliotecas de Steam**: elige `…\Steam\steamapps\common` (o `steamapps`).
   Usa los `appmanifest` para el nombre real, lanza por Steam y descarga
   automáticamente la portada, el fondo y el logo oficiales de la CDN de Steam.

## Portadas y fondos propios

Para cada juego, el launcher busca (en este orden):

| Dónde | Portada (cuadrada) | Fondo (panorámico) | Logo |
|---|---|---|---|
| `<carpeta>\covers\` | `Nombre del juego.jpg` | `Nombre del juego-hero.jpg` | `Nombre del juego-logo.png` |
| Dentro de la carpeta del juego | `cover.jpg`, `poster.jpg`, `boxart.jpg` | `hero.jpg`, `background.jpg`, `keyart.jpg` | `logo.png` |
| Junto a un acceso directo | `Juego.jpg` | `Juego-hero.jpg` | `Juego-logo.png` |

También puedes elegir la imagen desde el menú **⋯** del juego. Si no hay
imagen, usa el icono del `.exe` sobre un degradado con su color dominante.

## De dónde sale la información de los juegos

Para cada juego se prueban varias fuentes y se combinan:

1. **Tienda de Steam** (en español): descripción, géneros, fecha, desarrollador,
   editor, PEGI/ESRB, valoración de los jugadores, Metascore, capturas y arte oficial.
   Los juegos que no son de Steam se buscan por nombre.
2. **Wikidata y Wikipedia**, para los juegos que no están en Steam o cuando a
   Steam le faltan datos: descripción (en español, o en inglés si no hay),
   desarrollador, editor, fecha, géneros, PEGI/ESRB, **nota de Metacritic** y
   portada. Si Wikidata conoce el AppID de Steam del juego, también se usa Steam.
3. **GOG** (catálogo público): portada, fondo, icono, descripción, géneros,
   desarrollador, fecha y valoración de juegos que no están en Steam.

**Iconos**: se descargan de internet: el icono oficial en alta resolución de
Steam, el de GOG o el de Wikidata. Solo si no aparece en ningún sitio se usa
el icono grande (256 px) que lleva el propio `.exe`.

Ninguna fuente necesita clave, cuenta ni configuración.

Solo se aceptan resultados cuyo nombre coincida con el del juego. Si sale el
juego equivocado o no encuentra nada, usa **⋯ → Buscar información…** y escribe
el nombre exacto.

No se hace scraping de Google: lo prohíben sus condiciones, bloquea a los
programas con captchas y dejaría de funcionar sin avisar.

### Base de datos

Todo se guarda en una base de datos SQLite,
`%APPDATA%\Aurora Launcher\aurora.sqlite`, y las imágenes descargadas en
`%APPDATA%\Aurora Launcher\cache\art`, así que después funciona sin internet:

- `games`: tu biblioteca, con última partida, tiempo jugado y tu valoración.
- `game_info`: descripción, géneros, notas, edad, capturas, fuentes y rutas de
  las imágenes de cada juego.

La información se refresca cada 30 días (los juegos no encontrados se
reintentan a los 3 días). En *Ajustes → Información de los juegos* puedes
**buscar la información que falta** o **actualizar todo** a mano. El archivo se
puede abrir con cualquier visor de SQLite (por ejemplo DB Browser for SQLite).

El tiempo jugado se cuenta para los juegos que el launcher abre directamente
(`.exe` y accesos directos); los de Steam los cuenta Steam.

## Música y sonidos personalizados

En *Ajustes → Música del menú*:

- **Música de fondo**: alterna entre *Ambiente Aurora*, *Mi música* y *Desactivada*.
- **Elegir canción… / Elegir carpeta de música…**: mp3, ogg, wav, m4a, flac…
  Con una carpeta se reproducen todas en aleatorio y "Siguiente" en el centro
  de control salta de canción.
- Volumen de la música y de los efectos por separado.

En *Ajustes → Sonidos de la interfaz → Personalizar sonidos…* se abre la
carpeta `%APPDATA%\Aurora Launcher\sonidos`. Pon ahí archivos con estos
nombres (cualquier formato de audio) y pulsa **Recargar sonidos**:

| Archivo | Cuándo suena |
|---|---|
| `mover` | Al moverte entre juegos y opciones |
| `aceptar` | Al confirmar |
| `atras` | Al volver atrás |
| `abrir` | Al abrir un menú, la biblioteca o el centro de control |
| `cerrar` | Al cerrar el centro de control |
| `jugar` | Al abrir un juego |
| `error` | Cuando algo falla |
| `arranque` | Al iniciar el launcher |
| `volver` | Al volver al inicio tras cerrar un juego |

Los que no pongas siguen usando el sonido integrado.

## Controles

| Acción | Teclado | Mando |
|---|---|---|
| Moverse | Flechas | Cruceta / stick izquierdo |
| Jugar / aceptar | Enter | A / ✕ |
| Atrás | Esc | B / ○ |
| Opciones del juego | Tab | Options / Y / △ |
| Información del juego | Flecha abajo desde *Jugar* (o rueda del ratón) | Abajo |
| Centro de control | F1 o Inicio | Botón central / View / Share |
| Buscar | Empieza a escribir | — |
| Volver al launcher desde un juego | Ctrl + Alt + Inicio | — |

## Uso

Requiere [Node.js](https://nodejs.org) 20 o superior.

```bash
npm install
npm start          # pantalla completa
npm run dev        # en ventana
```

Para probar solo la interfaz en un navegador (con juegos de ejemplo), abre
`src/renderer/index.html` con cualquier servidor estático, por ejemplo
`npx serve src/renderer`.

### Crear el instalador para Windows

```bash
npm run dist       # genera dist/Aurora Launcher Setup x.y.z.exe y la versión portable
```

El workflow `.github/workflows/build-windows.yml` lo hace solo en GitHub en
cada push a `main` y actualiza la release **Última versión**. Si subes una
etiqueta `v1.2.3`, crea además una release con ese número.

Para que arranque con Windows, pon un acceso directo a `Aurora Launcher.exe`
en `shell:startup`.

## Estructura

```
src/
  main.js        proceso principal: ventana, lanzamiento de juegos, IPC
  scanner.js     detección de juegos, ejecutables, Steam y portadas
  metadata.js    información, portadas e iconos (Steam, GOG, Wikidata/Wikipedia)
  exeicon.js     icono grande sacado del .exe (último recurso)
  db.js          base de datos SQLite (biblioteca, estadísticas e información)
  config.js      configuración en %APPDATA%\Aurora Launcher\config.json
  preload.js     API segura para la interfaz
  renderer/
    index.html   estructura de la interfaz
    styles.css   estilos y animaciones
    app.js       lógica de la interfaz, navegación y secuencia de lanzamiento
    audio.js     música de fondo y sonidos (integrados o propios)
    ambient.js   fondo animado y animación de arranque
    demo.js      modo demo cuando se abre fuera de Electron
```

## Notas

- Si un juego pasa por un lanzador intermedio que se cierra enseguida
  (habitual en algunos juegos), el launcher se queda minimizado; vuelve con
  Ctrl + Alt + Inicio o haciendo clic en su icono de la barra de tareas.
- Es un proyecto independiente, sin relación con ningún fabricante de consolas.
  No incluye logos, sonidos ni recursos de terceros.
