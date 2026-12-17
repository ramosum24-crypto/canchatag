# TROPSIQ — Football Intelligence Platform

*Decode the Game.* (Antes se llamaba **CanchaTag**.)

Es un programa básico, al estilo de Nacsport o LongoMatch, que funciona **en el navegador**. No necesita instalación ni internet.

## Cómo abrirlo
**Programa de escritorio (recomendado):** descarga `TROPSIQ_x.y.z_x64-setup.exe` de la página de
[Releases](https://github.com/ramosum24-crypto/canchatag/releases/latest) e instálalo. No pide permisos de administrador.
Cuando haya una versión nueva aparece el botón verde **⬆ Actualizar a x.y.z** arriba a la derecha: un clic y se reinicia ya actualizado.
Quien tenga instalado CanchaTag (2.1.0 o anterior) recibe TROPSIQ como una actualización normal: el instalador quita el programa viejo y conserva todos los análisis guardados.

**En el navegador (sin instalar):** abre `src/index.html` en Chrome o Edge.

Luego pulsa **Abrir video** y elige el archivo del partido, o **arrástralo** a la ventana. Lo más compatible es **MP4 (H.264)**.

> El video **no se copia ni se sube** a ningún lado: se reproduce desde tu computadora.
> Al volver a abrir el programa aparece **↻ Reconectar último video**, que lo carga con un clic. Si ya hay permiso, el video se carga solo.

## Cómo está organizada la pantalla
- **A la izquierda, siempre fijo:** el video, su barra de reproducción con los marcadores, los controles, las herramientas de dibujo y la línea de tiempo.
- **A la derecha, un espacio de trabajo a la vez** (se elige arriba):
  - **Etiquetar**: panel de eventos y descriptores, mini-cancha y lista de eventos con sus filtros.
  - **Tracking**: datos de posiciones. Tres vistas: *En vivo* (cancha 2D), *Estructura* (formación y líneas de cada equipo, y su evolución durante el partido) y *Situaciones* (momentos propuestos para validar).
  - **Análisis**: matriz y mapa de los eventos filtrados.
  - **Playlists**: presentaciones, modo pantalla completa y exportación de video.
- Las teclas de los eventos funcionan desde cualquier espacio: puedes etiquetar mirando la cancha 2D.
- Arriba: **Abrir video**, **Proyecto** (guardar, abrir, nuevo partido, editar panel), **Importar / Exportar** y **?** (ayuda).

## Flujo de trabajo
1. **Etiqueta** (espacio Etiquetar): reproduce el video y, cuando pase algo, pulsa un botón de **evento** (por ejemplo "Pérdida") o su tecla (`R`).
   - El clip guarda unos segundos **antes** y **después** del clic. Se configuran en *Editar panel*.
   - En modo **duración** (⏱) pulsas una vez al empezar y otra al terminar. Sirve, por ejemplo, para la posesión.
2. **Describe**: el evento recién creado queda seleccionado. Pulsa sus **descriptores**: zona, carril, resultado o jugadora.
3. **Ubica**: en la **mini-cancha** del panel (ataque siempre hacia la derecha):
   - **Clic** = el punto donde pasó la acción.
   - **Arrastrar** = origen y destino (pase, tiro, conducción).
   - Con *Autocompletar zona y carril* activado, se marcan solos los descriptores de zona (tercio) y carril, si existen en el panel.
4. **Dibuja**: pausa y elige una herramienta. Cada dibujo queda **anclado a ese instante** (marcador amarillo ▼ en la línea de tiempo) y se vincula al evento que lo contiene.
   - Al reproducir (o al ver los clips), el video se **congela** en ese instante durante los segundos indicados en ❄ (3 s por defecto), muestra el dibujo y sigue solo. *Auto-pausa: no* desactiva esto.
   - Herramientas: lápiz, flecha, **flecha curva** (arrastra, mueve para curvar, clic para fijar), línea, **línea conectada** (clic en cada punto, doble clic o Enter para terminar), círculo, **foco** (oscurece todo menos la jugadora) y zona.
   - Para editar o borrar un dibujo, haz clic en su marcador ▼ y usa ↶ o *Limpiar*.
5. **Revisa**:
   - La **barra de reproducción** (bajo el video) funciona como la de YouTube: clic para saltar, arrastra para recorrer. Encima tiene una franja con los **marcadores** de todo el partido, con el color de cada evento:
     barra llena = evento registrado a mano · barra punteada = evento del tracking ya confirmado · barra hueca con borde discontinuo = sugerencia del tracking pendiente · ▼ amarillo = dibujo.
     Pasa el ratón por un marcador para ver su información; haz clic para ir a él.
   - En la **línea de tiempo**, cada fila es un tipo de evento (la última, *Sugerencias*, muestra las del tracking). Haz clic para saltar a esa jugada.
   - La **lista de eventos** tiene filtros combinados: añade varias condiciones (evento, descriptores, "con ubicación", "con dibujo", "detectado por el tracking", "registrado a mano", "en alguna playlist") y elige **Todas (Y)** o **Alguna (O)**. En modo Y, los tipos de evento elegidos se suman entre sí, porque un evento solo tiene un tipo.
   - Marca varios eventos con su casilla para enviarlos juntos a una playlist.
   - La **matriz** cuenta eventos × descriptores. Haz clic en un número para filtrar esos clips.
   - El **mapa** muestra los eventos filtrados como puntos y flechas (por color de evento) o como **mapa de calor** del origen, del destino o del **movimiento** (con tracking: por dónde se movió tu equipo durante los clips filtrados). Los eventos del tracking dibujan además la trayectoria del balón, y las sugerencias pendientes aparecen huecas (casilla *Sugerencias*).
6. **Presenta** (espacio **Playlists**):
   - Crea playlists por partido ("Salida de balón", "Rival - Balón parado", "Individual #9"…) con el botón **＋▤** de cada evento, con **Enviar filtrados a Playlist** o con los eventos marcados.
   - Abre una playlist para **reordenar** sus clips (arrastra el asa ⋮⋮ o usa ▲ ▼) y escribir una **nota táctica** en cada uno. La nota aparece como cintillo durante la reproducción.
   - **⛶ Presentar** reproduce la playlist a pantalla completa, con pausas tácticas, dibujos y notas. `←` / `→` cambian de clip, `Espacio` pausa y reanuda (también durante una pausa táctica), `Esc` vuelve al listado.
   - **▶ Ver clips filtrados**, en Etiquetar, sigue reproduciendo seguidos todos los clips del filtro.
7. **Guarda y comparte**:
   - El análisis se guarda **automáticamente** en el navegador.
   - **Proyecto › Guardar proyecto** descarga un `.json` de respaldo (incluye ubicaciones, dibujos, playlists y sugerencias). Los `.json` de versiones anteriores se abren sin problema.
   - **Importar / Exportar** › **Exportar CSV** genera una tabla para Excel, con separador `;`, coordenadas X/Y y número de dibujos.
   - **Importar / Exportar** › **XML Sportscode** exporta los eventos al formato de intercambio de Hudl Sportscode; **Importar XML** los trae de vuelta o desde otro programa (ver más abajo).
   - **⤓ Exportar video**, en una playlist, genera un video con los clips, los dibujos, las pausas tácticas y las notas ya incrustados.

## Atajos de teclado
| Tecla | Acción |
|---|---|
| Espacio | Reproducir / pausa |
| J | Atrás. Repite para ir más rápido (1×, 2×, 4×). Si va rápido hacia adelante, primero frena |
| K | Pausa |
| L | Adelante. Repite para subir la velocidad (1× → 1.5× → 2× → 4×) |
| ← / → | Atrás / adelante 5 s |
| Shift + ← / → | Cuadro por cuadro |
| Q, W, E, R, T, Y, U, I, O, P | Eventos de la plantilla |
| 1 a 6, Z, X | Descriptores de zona, carril y resultado |
| Enter | Terminar la línea conectada o fijar la flecha curva |
| Supr | Borrar el evento seleccionado (o el dibujo, si estás dibujando) |
| Esc | Cancelar el trazo / salir del modo dibujo / cerrar un menú |
| Inicio / Fin (con la barra de reproducción enfocada) | Ir al principio / al final del video |

**En el modo presentación:** `←` / `→` clip anterior / siguiente · `Espacio` pausa / reanuda · `Inicio` primer clip · `Esc` salir.

J, K y L están reservadas: no se pueden asignar a eventos ni descriptores.

## Personalizar el panel
En **✎ Editar panel** (espacio Etiquetar, o *Proyecto › Editar panel*) puedes:
- Crear, renombrar o quitar eventos y descriptores.
- Cambiar colores, teclas y segundos antes y después.
- Usar **Exportar panel** e **Importar panel** para compartir la misma plantilla con todo el cuerpo técnico.

La plantilla inicial incluye estos elementos:
- **Eventos:** ataque posicional, contraataque, transición defensiva, pérdida, recuperación, tiro, córner, tiro libre, gol a favor y gol en contra.
- **Descriptores:** zona (defensiva, media, ofensiva), carril (izquierdo, central, derecho), resultado (exitoso, fallido) y jugadora (#1 a #11).

El autocompletado de zona y carril reconoce grupos llamados "Zona"/"Tercio" y "Carril"/"Pasillo"/"Banda", con nombres como *Defensiva / Inicio*, *Media / Creación* y *Ofensiva / Finalización*, o *Izquierdo / Central / Derecho*.

## Tracking (posiciones de todas las jugadoras)
**Qué es:** las posiciones (x, y) en metros de las 22 jugadoras y del balón, varias veces por segundo. TROPSIQ las lee de archivos que generan sistemas de seguimiento y las sincroniza con tu video. En el programa de escritorio también puede **sacarlas del video** con pitch-replay (ver *Extraer tracking del video*). Con eso dibuja la cancha 2D, mide la forma y la estructura de cada equipo y propone situaciones.

En el espacio **Tracking**, **Abrir datos de tracking** acepta:
- **Una carpeta de [pitch-replay](https://github.com/ramosum24-crypto/pitch-replay)** con `match.json` y `frames.parquet` (y `view.parquet` si existe).
- **Los dos CSV de tracking de Metrica** (`..._RawTrackingData_Home_Team.csv` y `..._Away_Team.csv`), como los datos abiertos de muestra de Metrica Sports.

También puedes arrastrar la carpeta o los archivos a la ventana.

**Sincronizar** (sección *Sincronía con el video*, abierta mientras no sincronices): pausa el video justo en el saque inicial y pulsa **⚽ El saque inicial es ahora**. Afina con −1 s, −1 fot., +1 fot. y +1 s, o escribe el desfase en segundos (el segundo del video donde empieza el tracking). Sin video, usa la barra para recorrer el tracking.

**Qué muestra la vista En vivo:**
- **Forma**: el polígono que encierra a cada equipo (sin la arquera), con su ancho, largo y área.
- **Estructura**: las líneas de cada equipo (defensa, medio, ataque) y su formación, con la posición media de ±2 s para que no tiemble.
- **Línea defensiva**: la jugadora más retrasada, y su altura desde la propia línea de fondo.
- **Espacios**: qué equipo llega antes a cada metro cuadrado de la cancha.
- **Estelas** de los últimos 2 s y etiquetas con dorsal o km/h (en naranja los sprints, más de 25 km/h).
- **Posesión y pases** acumulados hasta ese momento.
- **Clic en una jugadora**: su velocidad y los metros que lleva recorridos.

Elige en **Nuestro equipo** cuál es el tuyo. Si la dirección de ataque sale al revés, marca **Invertir dirección**.

**Ubicación automática:** con **Ubicar eventos con el balón** activado, cada evento que etiquetas toma la posición del balón en ese instante. Con ella se marcan la zona y el carril y, si el tracking trae dorsales (Metrica), la jugadora más cercana. El botón **⚽ Del tracking**, junto a la mini-cancha, hace lo mismo con el evento seleccionado.

### Extraer tracking del video (programa de escritorio)
En el espacio **Tracking**, **Extraer tracking del video…** hace todo el proceso de [pitch-replay](https://github.com/ramosum24-crypto/pitch-replay) sin terminal:
1. **Video**: elige el archivo del partido. La calibración (`<video>_calibracion.json`) y el tracking (carpeta `<video>_tracking`) se guardan junto a él.
2. **pitch-replay**: TROPSIQ lo busca solo (en el PATH y en las carpetas habituales de clones, como `Documentos\GitHub\pitch-replay`) y comprueba que tenga las librerías de extracción y si hay GPU. Si no lo encuentra, pulsa **Elegir carpeta…** y elige la carpeta del clon (la que tiene `.venv`).
3. **Opciones**: *Desde* y *Hasta* (por ejemplo `0:00` a `2:00` para probar con un tramo corto) y *Reusar la calibración guardada* si ya calibraste ese video.

Al pulsar **Calibrar y extraer**:
- Se abre la **ventana de calibración** de pitch-replay: haz clic en un punto del dibujo de la cancha y luego en el mismo punto del video, con al menos 4 puntos repartidos por imagen clave. Enter confirma la imagen, ← → cambia de imagen y **Esc guarda y cierra**.
- Luego corre la **extracción**, con las 12 etapas, el tiempo transcurrido y un *Detalle técnico* con la salida de pitch-replay. La primera vez descarga el modelo de detección (unos 100 MB). Con GPU NVIDIA va mucho más rápido.
- Al terminar, el tracking **se abre solo y ya sincronizado**: pitch-replay guarda en qué segundo del video empieza. Si el video abierto en TROPSIQ es otro, te avisa para que abras el correcto.

**Cancelar** detiene pitch-replay y lo que ya procesó queda en caché. Si el video ya tiene un tracking extraído, **Abrir el tracking ya extraído** lo carga sin repetir el proceso. Los errores conocidos (calibración de otro video, GPU sin memoria, sin conexión para el modelo…) se explican en español.

**Requisito:** pitch-replay instalado aparte con su parte de extracción (`uv venv --python 3.12` y `uv pip install -e ".[extract]"` en la carpeta del clon). La instalación con un clic llegará en una próxima versión. En la versión de navegador este botón no aparece.

Los cálculos siguen las reglas de pitch-replay: solo cuentan las posiciones observadas y los fotogramas donde la cámara ve la cancha. Posesión y pases son estimaciones por cercanía al balón (2,5 m). El proyecto guarda la sincronía y tu equipo, pero no los datos: al reabrir el partido, vuelve a abrir el tracking.

### Estructura del equipo
La vista **Estructura** resume cómo se ordenó cada equipo en un tramo:
- **Tramo**: alrededor del instante actual (±5 s, se actualiza al reproducir), el evento seleccionado, los eventos filtrados, el partido completo o el tramo elegido en la gráfica de evolución.
- **Fase**: *Todo*, *Con balón* o *Sin balón*, desde el punto de vista de tu equipo (por ejemplo, tu estructura defensiva frente a la ofensiva del rival). La posesión se arrastra hasta 3 s entre toques.
- Dibuja la **posición media** de cada jugadora (la arquera, hueca), las **líneas** que forman y la **formación** (4-3-3, 4-2-3-1, 3-5-2…). Tu equipo siempre ataca hacia la derecha; las líneas discontinuas marcan la altura de cada una de tus líneas y abajo se lee la distancia entre ellas.
- Tabla para ambos equipos: **formación**, **altura del bloque** (bajo, medio o alto, desde su portería), **largo**, **ancho**, **distancia entre líneas** y **área**.

Cómo se calcula: se promedian las posiciones en cámara (5 veces por segundo); cuenta cada jugadora que aparece en al menos el 30 % del tramo. La más retrasada es la arquera si está a menos de 22 m de su portería y 5 m por detrás de la siguiente. El resto se agrupa por profundidad en 3 líneas, o en 4 si eso separa claramente mejor. En tramos muy cortos o con muchas jugadoras fuera de cámara, la formación es orientativa.

### Evolución en el partido
Debajo de la tabla, la gráfica **Evolución en el partido** muestra cómo cambió la estructura de los dos equipos a lo largo del partido:
- Parte cada tiempo en **tramos** de 3, 5 o 10 minutos y en cada uno calcula lo mismo que la vista Estructura. El primer y el segundo tiempo (y la prórroga, si la hay) se ven separados, con los minutos de juego (45+2', 90+3'…).
- **Medida**: altura del bloque (con las zonas bajo, medio y alto), largo, ancho, distancia entre líneas o área. Una línea por equipo, con su color.
- Debajo, una **franja por equipo con su formación**. Los tramos seguidos con el mismo dibujo se unen y cada **cambio de formación** se marca con una raya cian.
- Respeta la **Fase** y la casilla **Rival**: con *Sin balón* ves cómo defendió tu equipo minuto a minuto.
- **Pasa el ratón** por un tramo para ver todas sus medidas. Con un **clic**, el video salta a ese minuto y la cancha de arriba muestra ese tramo. La línea cian vertical marca dónde va el video.
- Un punto **hueco con línea punteada** significa que el tramo tuvo pocos datos en cámara (menos de 30 s o del 15 % del tramo). Un hueco en la línea es un tramo sin jugadoras suficientes. Tómalos como orientativos.

Con el tracking abierto, la **mini-cancha** muestra a las jugadoras en el instante del video, y al seleccionar un evento del tracking se resalta su protagonista y la trayectoria del balón.

### Detección de situaciones (sugerencias)
**🔍 Detectar situaciones** recorre todo el tracking y propone momentos que pueden interesar. Son **sugerencias**: nunca se convierten en eventos sin que las aceptes.

| Situación | Cómo se detecta |
|---|---|
| Transición ofensiva / defensiva | Cambio de posesión estimada (balón a ≤ 2,5 m) que se mantiene. Indica cuántos metros avanzó el balón después; "rápida" si fueron 25 m o más |
| Llegada a último tercio | El equipo con el balón entra en el último tercio (necesita conocer la dirección de ataque) |
| Presión alta | El rival tiene el balón en su campo y hay 3 o más de las nuestras a menos de 12 m durante al menos 1,2 s; indica si se recuperó en los 5 s siguientes (necesita la dirección de ataque) |
| Superioridad / inferioridad junto al balón | Diferencia de 2 o más jugadoras a menos de 15 m del balón durante al menos 2 s |
| Sprint | Una jugadora de tu equipo a más de 7 m/s durante al menos 1 s |

Revisa las sugerencias en **Tracking › Situaciones** (el número sobre *Tracking* son las pendientes): filtra por tipo, elige con qué evento del panel se guardan (o **＋ Crear** uno nuevo), y pulsa **✓ Aceptar**, **✕** para descartar o **▶** para ver el momento. Al aceptar se crea un evento normal (marcado ⚙ Auto) con su nota, ubicación, zona, carril y la jugadora si se conoce. Las descartadas se pueden recuperar con ↺. Al volver a detectar, se conservan las que ya aceptaste o descartaste.

Las detecciones son **reglas sencillas** sobre posiciones, no visión artificial, y su "confianza" es orientativa. No detecta ocupación de espacios a nivel de partido completo ni dibuja sobre la imagen del video (para eso haría falta calibrar la cámara).

## Intercambio con Sportscode (XML)
Se usa la estructura `<file><ALL_INSTANCES><instance>` con `ID`, `start`, `end` (segundos), `code`, `label` (`group` + `text`) y `free_text`, más `pos_x` / `pos_y` y los colores en `<ROWS>`.
- Evento → `code` · Descriptor → `label/text` · Grupo de descriptores → `label/group` · Nota → `free_text`.
- Datos propios de TROPSIQ (destino de la ubicación, origen "tracking") van como etiquetas del grupo `TROPSIQ`, para que no se pierdan en el viaje de ida y vuelta.
- Al importar se valida el archivo y se muestra un resumen antes de añadir nada: instancias válidas, las que ya existían (mismo evento y mismos tiempos) y los eventos o descriptores nuevos que se crearán en el panel. Las etiquetas sin grupo van a un grupo "Etiquetas". El `ID` original se conserva en el evento.

## Exportar video
**⤓ Exportar video** reproduce la playlist en segundo plano y la graba con los dibujos, las pausas tácticas (con su duración real) y las notas. Una barra muestra el progreso y se puede cancelar.
- Se graba **en tiempo real**: una playlist de 5 minutos tarda unos 5 minutos. Si minimizas la ventana, la grabación se pausa y sigue al volver.
- El formato depende del navegador: **MP4 (H.264)** si lo permite (Chrome y Edge recientes, y el programa de escritorio) y, si no, **WebM (VP9)**. El nombre del archivo y el aviso final indican siempre el formato real.

## Formato del proyecto (.json, versión 3)
- `events[].loc`: `{ x, y }` o `{ x, y, x2, y2 }`, de 0 a 100, con el ataque hacia la derecha.
- `events[].source`: `manual`, `tracker` (sugerencia aceptada) o `xml` (importado). `events[].track`: tipo de situación, jugadora y trayectoria del balón, si viene del tracking. `events[].extId`: el `ID` de Sportscode, si se importó.
- `telestrations[]`: `{ id, t, duration, eventId, shapes }`. `t` es el segundo exacto; `eventId` es `null` si es una anotación libre. Desde esta versión los dibujos se guardan respecto a la imagen del video (no a la ventana), así que no se descuadran al cambiar el tamaño.
- `playlists[]`: `{ id, name, items: [{ id, eventId, note }] }`, en el orden de reproducción.
- `suggestions[]`: detecciones del tracking con su estado (`pending`, `accepted`, `rejected`). Sus tiempos se guardan en segundos del tracking, así que siguen bien colocadas si cambias la sincronía.
- `id`: identifica el proyecto para reconectar su video.
- `tracking`: `{ key, label, offset, team, flip }` o `null`. Solo la sincronía y los ajustes, no las posiciones.

## Límites de esta versión
- Solo un video por proyecto y una cámara a la vez.
- La exportación de video es en tiempo real y no permite elegir calidad (se ajusta sola al tamaño del video, hasta 1080p).
- Los dibujos hechos con versiones anteriores sobre un video con franjas negras pueden verse algo desplazados: se guardaban respecto a la ventana.
- Retroceder con J depende de lo rápido que el navegador salte por el video: en archivos con pocos fotogramas clave puede verse a saltos.
- La reconexión del video solo funciona en Chrome y Edge. En Firefox hay que volver a abrir el archivo.
- Los datos del navegador se pierden si borras los datos de navegación. Por eso conviene usar **Proyecto › Guardar proyecto** después de cada partido.

## Archivos
- `src/index.html`, `src/styles.css`, `src/app.js`: la aplicación (interfaz, diseño y lógica).
- `src/tracking.js`: tracking, cancha 2D, estadísticas (adaptadas de pitch-replay, MIT) y detección de situaciones.
- `src/extract.js`: panel *Extraer tracking del video* (solo escritorio).
- `src/playlists.js`: playlists, modo presentación y exportación de video.
- `src/sportscode.js`: importación y exportación de XML de Sportscode.
- `src/vendor/hyparquet.js`: lector de archivos `.parquet` (hyparquet, MIT).
- `src/assets/`: logo de TROPSIQ (isotipo principal y versión reducida).
- `src-tauri/`: el programa de escritorio (Tauri): configuración, icono y actualizador.
- `src-tauri/src/pitch.rs`: localiza y ejecuta pitch-replay, envía su progreso y lee el resultado.
- `src-tauri/windows/hooks.nsh`: paso del instalador que reemplaza una instalación vieja de CanchaTag.
- `scripts/release.mjs`: publica una versión nueva.

## Para desarrollar y publicar versiones
Necesitas Node.js, Rust y Visual Studio Build Tools con el Windows SDK (ya instalados en esta computadora). Usa **PowerShell**, no Git Bash: en Git Bash el comando `link` de Git tapa al enlazador de Visual Studio. Los scripts cargan solos el entorno de compilación con `scripts/msvc-env.ps1`.

```powershell
npm install
. .\scripts\msvc-env.ps1
npm run dev
```
Abre el programa en modo desarrollo; los cambios en `src/` se ven al recargar (Ctrl+R).

Para publicar una versión nueva (la versión debe ser mayor que la actual):
```powershell
npm run release -- 2.1.0 "Qué cambió"
```
El script cambia el número de versión, compila y **firma** el instalador, guarda los cambios en git y crea el Release en GitHub con el instalador y `latest.json`. Los programas instalados lo detectan al abrirse.
Con `--dry` al final solo compila, sin publicar.

**Importante:** la clave de firma está en `C:\Users\<tu usuario>\.tauri\canchatag.key` y **no** se sube a GitHub. Haz una copia de seguridad (por ejemplo, en un USB o un gestor de contraseñas): si se pierde, los programas ya instalados no podrán actualizarse y habría que reinstalarlos a mano.

Por compatibilidad, algunos nombres internos siguen siendo los de CanchaTag: el `identifier` (`com.canchatag.desktop`, que define la carpeta de datos), el repositorio de GitHub (de ahí se descargan las actualizaciones), la clave de firma y las claves de guardado del navegador. Cambiarlos haría perder los análisis guardados o cortaría las actualizaciones.
