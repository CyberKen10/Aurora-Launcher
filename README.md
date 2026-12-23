# <img src="build/icon.png" width="44" align="top"> Aurora Launcher

Launcher de juegos para **Windows** con interfaz a pantalla completa estilo consola:
le das la carpeta donde tienes tus juegos y te los muestra en una fila con sus
portadas o iconos, fondo animado del juego seleccionado, botón **Jugar**, y al
abrir un juego hace la animación de entrada, enseña la imagen del juego como
pantalla de carga y después se aparta suavemente para dejar paso al juego.

![Inicio](docs/inicio.png)

| Información del juego | Lo que dice la crítica |
|---|---|
| ![Información del juego](docs/info-juego.png) | ![Lo que dice la crítica](docs/critica.png) |
| **Barra rápida (botón central del mando)** | |
| ![Barra rápida](docs/barra-rapida.png) | |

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
  carga, y luego funde a negro y el launcher se minimiza y le pasa el foco al
  juego (si el juego se minimizó al abrirse detrás de Aurora, lo vuelve a poner
  delante a pantalla completa).
- **Vuelta al inicio**: al cerrar el juego, el launcher vuelve al frente con
  una animación y el juego pasa a ser el primero de la fila.
- **Biblioteca** con todos los juegos y búsqueda (empieza a escribir en el inicio).
- **Mando, teclado y ratón**: mandos de Xbox y PlayStation (Gamepad API),
  flechas, Enter, Esc y Tab.
- **Barra rápida con el botón central del mando**, también **en mitad de una
  partida** (como la guía de Xbox): el juego en curso con *Volver al juego* y
  *Cerrar juego*, los **últimos jugados** para **cambiar de juego** (cierra el
  actual y abre el otro con su pantalla de carga) e *Ir al inicio*. Se maneja
  con el mando (cruceta/stick, A, B). Si el botón central no responde, mantén
  **Vista + Menú** (Back + Start) medio segundo, o pulsa Ctrl + Alt + Inicio.
- **Fondo animado del sistema**: azul profundo con cintas de luz y partículas
  flotando. Se ve en la biblioteca y en los juegos sin imagen (teñido con el
  color de su icono).
- **Animaciones**: arranque con partículas que forman un anillo de luz,
  casillas que se agrandan con rebote, fondo que se desliza en la dirección en
  la que te mueves, destello al pulsar Jugar, centro de control que sube desde
  abajo y difumina el inicio.
- **Información de cada juego** (baja desde *Jugar* y la página sube, como el
  panel de juego de la consola): descripción, géneros, fecha de lanzamiento,
  desarrollador y editor, **clasificación por edad** (PEGI, ESRB, USK, CERO,
  Australia o IARC, de Steam, Wikidata o Microsoft Store, con su explicación:
  p. ej. *ESRB T · Adolescentes: a partir de 13 años*),
  **valoración de los jugadores** en estrellas con el número de reseñas,
  **Metascore**, **capturas** (se abren a pantalla completa), tiempo jugado,
  última partida y **tu propia valoración** de 0 a 5 estrellas.
- **Lo que dice la crítica**: Metacritic, OpenCritic y las notas de IGN,
  GameSpot, Eurogamer, Famitsu, Game Informer, Polygon… Si no hay reseñas de
  jugadores, las estrellas muestran la nota media de la crítica.
- **Juegos de consola** (emuladores, accesos directos, ROMs con nombres como
  `Super Mario 64 (USA) [!]`): se limpia el nombre y la información, la nota y
  las plataformas salen de Wikipedia/Wikidata.
- **Centro de control** (F1, tecla Inicio o View/Share del mando): **tiempo
  total jugado**, últimos 7 días, número de partidas y el juego al que más has
  jugado; Inicio, Biblioteca, música (pausar / siguiente), Ajustes, Minimizar y Salir.
- **Tiempo de juego real**: se cuenta desde que abres el juego hasta que se
  cierran todos sus procesos, también en juegos de Steam y en los que pasan por
  un lanzador intermedio. Cada partida se guarda en la base de datos; al cerrar
  el juego el launcher vuelve solo al frente.
- **Música del menú**: ambiente integrado (música generativa propia: pads
  suaves, bajo y campanillas con eco, nunca suena igual), **tu propia música**
  (una canción o una carpeta, en aleatorio) o nada. Se apaga con un fundido al
  abrir un juego y vuelve al regresar al inicio.
- **Música de cada juego**: al quedarte un momento en un juego suena su tema
  (con fundido; la música del menú baja mientras tanto). Ver
  [Música de cada juego](#música-de-cada-juego).
- **Se ven los juegos de la izquierda**: el juego anterior al seleccionado se
  queda asomando en el borde, así se sabe que hay más; al hacer clic vuelves a él.
- **Sonidos de interfaz** suaves con eco, cada uno **sustituible por el tuyo**.
- **Menú de opciones** por juego: cambiar portada, cambiar fondo, renombrar,
  **elegir ejecutable**, abrir ubicación y ocultar.
- **Pantalla de carga hasta que el juego abre**: se queda hasta que el juego
  muestra su ventana (no se ve el escritorio mientras carga). Si tarda, Esc o B
  vuelve al inicio sin cerrarlo.
- **Pantalla "Cerrando juego"**: al cerrar el juego desde la barra lateral,
  Aurora se pone delante con la imagen del juego y *Cerrando juego*, espera a
  que el juego se haya cerrado del todo y sólo entonces vuelve al inicio. No se
  ve el escritorio en ningún momento (también al cambiar de juego desde la barra).
- **Si un juego no abre** (o se cierra nada más abrirse), sale la lista de
  ejecutables de su carpeta para elegir el bueno, o *Buscar en el equipo…*. En
  esa lista también salen los **accesos directos** del juego (`.lnk` y `.url`):
  los de su carpeta y los que tengas sueltos en la carpeta raíz de tus juegos
  (la de Ajustes) que apuntan al juego, abren su juego de Steam o se llaman
  como él. Si
  Windows no deja abrirlo directamente (p. ej. necesita administrador), se abre
  como al hacer doble clic.

## Qué juegos detecta

Añade una o varias carpetas en *Ajustes → Añadir carpeta*. Reconoce:

1. **Carpetas de juegos**: cada subcarpeta con un `.exe` dentro es un juego.
   Elige el ejecutable con más pinta de ser el juego (descarta desinstaladores,
   redistribuibles, crash handlers, anti-cheat…).
   Si una subcarpeta no tiene `.exe` pero sí un **acceso directo** (`.lnk` o
   `.url`), ese acceso cuenta como el ejecutable del juego y se añade igual.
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
| Dentro de la carpeta del juego (o su subcarpeta `artwork`) | `cover.jpg`, `poster.jpg`, `boxart.jpg`, `portada.jpg` | `hero.jpg`, `fondo.jpg`, `keyart.jpg`, `fanart.jpg` | `clearlogo.png` |
| Junto a un acceso directo | `Juego.jpg` | `Juego-hero.jpg` | `Juego-logo.png` |

Si usas **⋯ → Buscar información…**, las imágenes que encuentre en internet
pasan por delante de las de la carpeta del juego. Las que eliges tú desde el
menú (*Cambiar portada*, *Cambiar imagen de fondo*) mandan siempre.

También puedes elegir la imagen desde el menú **⋯** del juego. Si no hay
imagen, usa el icono del `.exe` sobre un degradado con su color dominante.

## De dónde sale la información de los juegos

Para cada juego se prueban varias fuentes y se combinan:

1. **Tienda de Steam** (en español): descripción, géneros, fecha, desarrollador,
   editor, PEGI/ESRB, valoración de los jugadores, Metascore, capturas y arte oficial.
   Los juegos que no son de Steam se buscan por nombre.
2. **Wikidata y Wikipedia**, para todos los juegos (de PC y de consola):
   descripción (en español, o en inglés si no hay), desarrollador, editor,
   fecha, géneros, plataformas, PEGI/ESRB y portada. De la tabla de reseñas del
   artículo en inglés salen la **nota de Metacritic**, **OpenCritic** y las
   notas de cada medio. Si Wikidata conoce el AppID de Steam del juego, también se usa Steam.
3. **GOG** (catálogo público): portada, fondo, icono, descripción, géneros,
   desarrollador, fecha y valoración de juegos que no están en Steam.

4. **Microsoft Store** (catálogo público, sin clave): fondo en alta resolución,
   carátula, descripción y valoración de los jugadores de muchísimos juegos de
   consola (Xbox 360 retrocompatibles, Xbox One/Series) y de PC.
5. **LaunchBox Games DB** (base de datos abierta de los lanzadores de juegos,
   sin clave): fondos (*fanart*) y capturas a tamaño completo (hasta 4K),
   carátulas y logos de casi cualquier juego, también de PS2, PS3, Nintendo…
   Se usa cuando las demás fuentes no tienen un fondo nítido o capturas.

**Imagen de fondo**: arte oficial de Steam (con su ruta actual) → fondo de GOG →
fondo de Microsoft Store → fondo o captura de LaunchBox → una captura grande del
juego. Sólo valen imágenes **nítidas**: apaisadas y de al menos 1280 px de ancho
(se mide cada imagen al descargarla); las pequeñas se saltan y se sigue buscando
en la siguiente fuente. Si no hay ninguna, de fondo va **la portada nítida a la
mayor resolución que haya** (nunca difuminada).

**Carátulas**: se ven enteras, sin recortar. Si no son cuadradas, se colocan
sobre una versión difuminada de sí mismas. En la pantalla de inicio, la portada del
juego se muestra además en grande a la derecha, en todos los juegos que la
tengan (con su imagen de fondo detrás o, si no tiene, su propia portada).

**Logos** (el nombre del juego con su logo, debajo de la portada): Steam →
Microsoft Store → *Clear Logo* de LaunchBox → Wikidata. A los juegos que ya
tenían su información guardada sin logo se les busca sólo el logo, una vez. Si
no existe en ningún sitio, el nombre se muestra con aspecto de logo: letra
gruesa en mayúsculas, con brillo y sombra del color del juego, y el subtítulo
(lo que va tras `:` o ` - `) en una placa debajo.

**Iconos**: se descargan de internet: el icono oficial en alta resolución de
Steam, el de GOG o el de Wikidata. Solo si no aparece en ningún sitio se usa
el icono grande (256 px) que lleva el propio `.exe`.

Ninguna fuente necesita clave, cuenta ni configuración.

**Al abrir Aurora** (tras la animación) se prepara toda la biblioteca: la
información, las imágenes y la música de cada juego, con una barra de progreso,
el juego y lo que se está buscando (*Buscando en Steam*, *Buscando fondos y
capturas en LaunchBox*, *Descargando su música*…). Cualquier tecla o **A** en el
mando entra ya y la carga sigue en segundo plano. Mientras se busca algo en
internet (también con *Buscar información…*), abajo a la derecha se ve qué
juego y qué paso.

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

**Lo que se descarga una vez se queda en el PC**: la información y las imágenes
de cada juego, las imágenes que se cogen directamente de Steam y las capturas
(en `cache\web`) y la música de cada juego (en `temas\deezer`). Al abrir Aurora
no se vuelve a descargar nada y todo funciona sin internet. Lo único que se
vuelve a mirar son los juegos de los que no se encontró nada (a los 3 días, y
sólo si hay conexión). En *Ajustes → Información de los juegos* puedes
**buscar la información que falta** o **actualizar todo** a mano. El archivo se
puede abrir con cualquier visor de SQLite (por ejemplo DB Browser for SQLite).

El tiempo jugado se cuenta para los juegos que el launcher abre directamente
(`.exe` y accesos directos); los de Steam los cuenta Steam.

## Barra dentro del juego (DirectX 9, 11 y 12, OpenGL y Vulkan)

Normalmente la barra rápida es una ventana que se pone encima del juego. Con
algunos juegos eso no basta: en **pantalla completa exclusiva** Windows no deja
ver nada encima, y otros juegos salen de pantalla completa en cuanto aparece
otra ventana. Por eso la barra va **dentro del propio juego**, y viene
**activada por defecto en todos los juegos**: abre el juego desde Aurora y
pulsa el botón central del mando.

- Los juegos con **antitrampas** se saltan solos (la barra va por encima, como
  una ventana), salvo que desactives la comprobación en Ajustes.
- Para quitarla en un juego: opciones del juego (botón ··· o Tab) →
  **Barra dentro del juego: desactivada**.

Cómo funciona:

- Aurora dibuja la barra sin ventana y le pasa cada fotograma al juego por una
  memoria compartida. Dentro del juego:
  - **DirectX 9, 11 y 12 y OpenGL** (también juegos de Steam): Aurora carga en el
    juego una DLL pequeña (`aurora_overlay64.dll` o `32`) que pinta la barra
    encima de cada imagen justo antes de mostrarla, igual que hacen el overlay de
    Steam, Discord o RivaTuner. En DirectX 12 se dibuja en la misma cola de la
    tarjeta gráfica que usa el juego; en DirectX 9 y OpenGL se guarda y se
    devuelve todo el estado del juego.
  - **Vulkan**: una capa de Vulkan registrada solo para tu usuario, que solo se
    activa en los juegos que **abre Aurora** con la opción encendida (no en los
    que abre Steam por su cuenta).
- El juego **no pierde el foco**, no sale de pantalla completa, no se minimiza y
  sigue funcionando debajo. Mientras la barra está abierta el juego no recibe
  el mando (XInput y DirectInput), para que no saltes ni dispares al moverte por
  la barra. Si el juego tiene la DLL pero no se puede dibujar dentro (DirectX 10,
  p. ej.), se usa la barra normal por encima y el mando también se bloquea.
- Si Aurora se cierra o se cuelga con la barra abierta, a los 3 segundos el
  juego vuelve a la normalidad.
- Si no se puede (DirectX 10 u 8, Vulkan abierto desde Steam…), se usa la barra
  normal por encima.
- **Nunca se activa en juegos con antitrampas** (EA Javelin, como en EA Sports FC;
  Easy Anti-Cheat, BattlEye, Vanguard, etc.): Aurora lo busca en la carpeta del
  juego, junto a su ejecutable y entre los programas en marcha, y no lo permite,
  porque meter algo dentro de esos juegos puede suponer un baneo. Se puede
  desactivar en *Ajustes → Comprobar antitrampas antes de meter la barra* (pide
  confirmación): entonces Aurora lo intenta igualmente y lo apunta en el registro,
  pero el antitrampas puede bloquearlo o banear la cuenta.
- En esos juegos puedes activar **Quitar el mando al juego con la barra** en sus
  opciones: la barra normal se queda con el foco, así que la mayoría de juegos
  dejan de leer el mando mientras está abierta. Algunos juegos a pantalla
  completa se minimizan al perder el foco; al cerrar la barra Aurora los vuelve a
  poner delante.
- Si el juego se ejecuta como administrador, Aurora también tiene que ejecutarse
  como administrador para poder meter la barra.
- Algunos antivirus (Windows Defender incluido) pueden avisar del inyector
  (`aurora_inject64.exe`), porque usa la misma técnica que los overlays. Todo el
  código está en `native/overlay`.
- Qué ha pasado en cada juego (API detectada, resolución, errores) se guarda en
  *Ajustes → Ver registro de la barra dentro del juego*.

## Música de cada juego

Al quedarte en un juego del inicio (menos de un segundo) suena su música
principal en bucle; al cambiar de juego se funde con la del siguiente y, si no
tiene, vuelve la música del menú. Se busca, por orden:

1. La que elijas tú: menú **⋯ → Música del juego… → Elegir archivo de música…**
2. Un archivo en la carpeta del juego (o en su subcarpeta `_aurora`) llamado
   `theme`, `main theme`, `music`, `musica`, `soundtrack`, `ost`, `bso` o
   `tema` (mp3, ogg, m4a, opus, flac, wav, webm…). Por ejemplo
   `D:\Juegos\Hollow Knight\theme.mp3`.
3. **Deezer**: el fragmento oficial de 30 segundos del tema principal, sacado
   de la **banda sonora oficial** del juego (su buscador público, sin clave ni
   cuenta). Aurora sólo acepta discos que se llamen como el juego más
   *Original Soundtrack*, *OST*, *The Music of…* y descarta versiones de fans
   (piano, lofi, metal, remix, covers…). Dentro del disco elige la pista que se
   llama como el juego o la que se llama *Main Theme*, *Title*, *Opening* o
   *Menu*; si no hay, la más escuchada. Ejemplos: Elden Ring → *Elden Ring*,
   Persona 5 → *Wake Up, Get Up, Get Out There*, Red Dead Redemption 2 →
   *American Venom*.
   - La primera vez se descarga y se guarda en `Datos\temas\deezer\`; luego
     suena desde el disco, también **sin internet**. Al probar otra canción se
     borra la anterior.
   - Mientras suena, debajo de *Jugar* pone la canción, el artista y Deezer.
   - Si no hay banda sonora oficial en Deezer, usa una **versión de fan** del
     tema (orquestal, piano, cover…; nunca bases de rap, memes ni versiones
     aceleradas). La canción o el disco tienen que llevar el nombre completo
     del juego y parecer un tema (*Theme*, *Main*, *Title*, *OST*, *From "…"*).
     Ejemplo: Yakuza 0 → *Intro Theme (From "Yakuza 0")*.
   - También busca **sencillos** con el tema del juego, que el buscador de
     canciones de Deezer a veces no da: Overcooked! All You Can Eat →
     *Main Menu (From 'Overcooked! All You Can Eat')*, de Ben Ridge.
   - Si tampoco hay, el **tema de la saga** (lo que va antes de `:`, ` - ` o
     `!` en el nombre): Naruto: The Broken Bond → *Naruto Main Theme*.
   - Junto al nombre de la canción pone si es versión de fan o de la saga.
   - Si no hay nada (p. ej. juegos deportivos, que usan canciones con
     licencia), sigue la música del menú (se vuelve a mirar a la semana).

No se usa YouTube ni webs que suben bandas sonoras sin permiso. En el menú del
juego (**⋯ → Música del juego…**) puedes **probar otra canción** de su banda
sonora, **elegir un archivo tuyo**, **buscarla otra vez** o dejar el juego
**sin música**; en *Ajustes → Música del menú* se desactiva para todos. Lo que
se ha elegido (o por qué no) queda en `Datos\temas.log`.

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
| Barra rápida (también dentro de un juego) | Ctrl + Alt + Inicio | Botón central, o Vista + Menú medio segundo |
| Centro de control | F1 o Inicio | View / Share |
| Buscar | Empieza a escribir | — |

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

## Icono

El icono de la aplicación está en `build/` (`icon.svg` es el original;
`icon.ico` y `icon.png` se generan a partir de él). Lo usan el `.exe`, el
instalador, los accesos directos, la ventana y la barra de tareas.

## Estructura

```
src/
  main.js        proceso principal: ventana, lanzamiento de juegos, IPC
  scanner.js     detección de juegos, ejecutables, Steam y portadas
  shortcuts.js   accesos directos de cada juego para elegir con qué se abre
  theme.js       música de cada juego (carpeta del juego o Deezer)
  webcache.js    imágenes de internet guardadas en el PC (funcionan sin conexión)
  metadata.js    información, portadas e iconos (Steam, GOG, Wikidata/Wikipedia)
  exeicon.js     icono grande sacado del .exe (último recurso)
  xinput.js      mando leído con XInput (funciona aunque el juego tenga el foco)
  gamectl.js     saber si un juego sigue abierto y cerrarlo
  ingame.js      barra dentro del juego: memoria compartida, inyector, capa de Vulkan
  overlay/       barra rápida del botón central
  db.js          base de datos SQLite (biblioteca, estadísticas e información)
  config.js      configuración en %APPDATA%\Aurora Launcher\config.json
  preload.js     API segura para la interfaz
  renderer/
    index.html   estructura de la interfaz
    styles.css   estilos y animaciones
    app.js       lógica de la interfaz, navegación y secuencia de lanzamiento
    audio.js     música de fondo, música de cada juego y sonidos
    ambient.js   fondo animado y animación de arranque
    demo.js      modo demo cuando se abre fuera de Electron
native/
  overlay/       barra dentro del juego (C++): DLL de DirectX 9/11/12 y OpenGL, capa
                 de Vulkan, inyector y bloqueo del mando; se compila con CMake en
                 GitHub Actions
  tests/         pruebas automáticas: "juegos" DirectX 9/11/12 y OpenGL en Windows
                 (con el inyector real) y "juego" Vulkan en Linux (lavapipe + capa
                 de validación)
  third_party/   MinHook (licencia BSD 2 cláusulas)
```

## Notas

- Si un juego pasa por un lanzador intermedio que se cierra enseguida
  (habitual en algunos juegos), el launcher se queda minimizado; abre la barra
  rápida con el botón central del mando o Ctrl + Alt + Inicio.
- La barra rápida se abre **sin quitarle el foco al juego** y ocupando solo su
  franja de la izquierda, para que el juego siga a pantalla completa y no se
  cierre ni se minimice. Dentro de un juego se maneja con el mando.
- **Botón central y Xbox Game Bar**: Windows abre su Game Bar con ese botón.
  Para que solo salga la barra de Aurora, desactívalo en *Configuración →
  Juegos → Xbox Game Bar* (o usa Vista + Menú).
- La barra rápida se ve encima de juegos en **ventana sin bordes** (lo normal
  hoy). Con pantalla completa exclusiva puede que Windows no la deje verse
  encima: pon el juego en modo "sin bordes" (borderless) o activa la
  **barra dentro del juego**.
- Dentro de un juego el mando se lee con XInput: mandos de Xbox y compatibles.
  Los de PlayStation funcionan ahí si usas Steam Input o DS4Windows; en el
  launcher funcionan siempre.
- *Cerrar juego* (y *cambiar de juego* desde la barra) cierra los procesos del
  juego: los que están dentro de su carpeta y, por nombre, sus ejecutables (así
  también se cierran los juegos de Steam o los que van como administrador).
  Primero le pide que se cierre, a los 3 s lo fuerza y, si Windows no deja
  cerrarlo porque va como administrador, lo cierra con permisos de
  administrador (Windows pide confirmación). Nunca toca carpetas generales
  como la raíz del disco, Windows o la de la biblioteca, ni programas que se
  llamen igual pero estén en otra carpeta.
- Es un proyecto independiente, sin relación con ningún fabricante de consolas.
  No incluye logos, sonidos ni recursos de terceros.
