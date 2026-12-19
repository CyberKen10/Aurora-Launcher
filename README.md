# Aurora Launcher

Launcher de juegos para **Windows** con interfaz a pantalla completa estilo consola:
le das la carpeta donde tienes tus juegos y te los muestra en una fila con sus
portadas o iconos, fondo animado del juego seleccionado, botón **Jugar**, y al
abrir un juego hace la animación de entrada, enseña la imagen del juego como
pantalla de carga y después se aparta suavemente para dejar paso al juego.

![Inicio](docs/inicio.png)

| Pantalla de carga | Biblioteca |
|---|---|
| ![Carga](docs/carga.png) | ![Biblioteca](docs/biblioteca.png) |

> Las capturas son del modo demo, con juegos y arte inventados.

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
- **Sonidos de interfaz** sintetizados (se pueden desactivar).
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

## Controles

| Acción | Teclado | Mando |
|---|---|---|
| Moverse | Flechas | Cruceta / stick izquierdo |
| Jugar / aceptar | Enter | A / ✕ |
| Atrás | Esc | B / ○ |
| Opciones del juego | Tab | Options / Y / △ |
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

También hay un workflow de GitHub Actions (`.github/workflows/build-windows.yml`)
que compila el instalador en Windows al subir una etiqueta `v*` o al lanzarlo a mano.

Para que arranque con Windows, pon un acceso directo a `Aurora Launcher.exe`
en `shell:startup`.

## Estructura

```
src/
  main.js        proceso principal: ventana, lanzamiento de juegos, IPC
  scanner.js     detección de juegos, ejecutables, Steam y portadas
  config.js      configuración en %APPDATA%\Aurora Launcher\config.json
  preload.js     API segura para la interfaz
  renderer/
    index.html   estructura de la interfaz
    styles.css   estilos y animaciones
    app.js       lógica de la interfaz, navegación y secuencia de lanzamiento
    sounds.js    sonidos sintetizados
    demo.js      modo demo cuando se abre fuera de Electron
```

## Notas

- Si un juego pasa por un lanzador intermedio que se cierra enseguida
  (habitual en algunos juegos), el launcher se queda minimizado; vuelve con
  Ctrl + Alt + Inicio o haciendo clic en su icono de la barra de tareas.
- Es un proyecto independiente, sin relación con ningún fabricante de consolas.
  No incluye logos, sonidos ni recursos de terceros.
