# Medición del renderizado de teselas vectoriales y del movimiento de la cámara

En un mapa que utiliza 28 teselas vectoriales (MVT), comparamos antes y después de 3 cambios. La mayor diferencia se observó en la rotación. El tiempo de CPU mediano para el renderizado de un fotograma disminuyó de 7.3 milisegundos a 4.3 milisegundos. El tiempo mediano desde que se solicitó un cambio de la vista hasta que se enviaron las órdenes de renderizado fue de aproximadamente 20 milisegundos para cualquier operación. En el zoom y el desplazamiento, algunos fotogramas experimentaron tiempos de espera más largos.

## Zoom, desplazamiento y rotación

Se midieron 48 fotogramas por cada operación. El valor de la izquierda en la tabla es la mediana (P50) y el de la derecha es el percentil 95 (P95). Observando el P95, se puede ver cuánto tiempo esperar en los fotogramas que tardan más. Se realizaron 5 mediciones en cada etapa, mostrando la mediana para cada P50 y P95. Todas las unidades están en milisegundos.

El tiempo de CPU aquí se refiere al tiempo transcurrido desde el inicio del renderizado hasta que se envían todas las órdenes de renderizado al navegador.

| Etapa | Zoom P50 / P95 | Desplazamiento P50 / P95 | Rotación P50 / P95 |
| --- | ---: | ---: | ---: |
| Antes del cambio | 5.1 / 8.0 | 4.6 / 7.4 | 7.3 / 8.4 |
| Primera vez | 4.2 / 7.7 | 4.0 / 7.1 | 7.2 / 7.7 |
| Segunda vez | 4.2 / 7.8 | 4.0 / 7.1 | 7.2 / 8.0 |
| Tercera vez | 4.0 / 6.7 | 4.0 / 4.4 | 4.3 / 5.1 |

La siguiente tabla muestra el tiempo desde que la aplicación llama a `setView` hasta que se envían las órdenes de renderizado del mismo fotograma. Incluye el tiempo de espera hasta que el navegador comienza el renderizado. No incluye el procesamiento de entrada de ratón o táctil, ni el tiempo hasta que la GPU termina el renderizado y se muestra en pantalla.

| Etapa | Zoom P50 / P95 | Desplazamiento P50 / P95 | Rotación P50 / P95 |
| --- | ---: | ---: | ---: |
| Antes del cambio | 20.0 / 23.8 | 19.9 / 25.5 | 19.9 / 27.6 |
| Primera vez | 19.9 / 28.6 | 20.0 / 41.5 | 19.8 / 26.8 |
| Segunda vez | 20.1 / 28.0 | 19.8 / 27.6 | 19.9 / 39.4 |
| Tercera vez | 20.2 / 35.7 | 20.2 / 39.9 | 20.1 / 25.2 |

## Carga inicial de las teselas

Se midió desde el momento en que se añadió una capa al mapa hasta los siguientes tres momentos.

- El color del píxel central cambia del color de la superficie terrestre.
- En un área de 64×64 píxeles centrales, más del 90% del contorno de la imagen final coincide.
- El renderizado se estabiliza y llega el evento `idle`.

Todos incluyen la mediana de 5 intentos, incluyendo el tiempo para leer los píxeles. El extremo derecho muestra el tiempo para decodificar 28 teselas en el navegador por separado del renderizado del mapa. Para cada intento, se calculó la mediana de los 3 intentos excluyendo el primero, y luego la mediana de 5 intentos.

| Etapa | Píxel central | Contorno central | `idle` | Solo decodificación |
| --- | ---: | ---: | ---: | ---: |
| Antes del cambio | 259.2 | 511.7 | 787.6 | 96.0 |
| Primera vez | 249.3 | 511.7 | 822.7 | 82.8 |
| Segunda vez | 274.2 | 488.1 | 773.6 | 84.4 |
| Tercera vez | 291.3 | 482.1 | 774.6 | 77.0 |

El tiempo hasta que se completa el contorno central disminuyó 29.6 milisegundos, mientras que el tiempo hasta que cambia el píxel central aumentó 32.1 milisegundos. Los resultados varían según el momento de la visualización inicial que se mida.

## Resultados al cambiar el orden de medición

Iniciando el navegador en el orden A·B·B·A·B·A·A·B, considerando el estado anterior como A y el tercer intento como B, midiendo tres veces por inicio. La tabla muestra las medianas de 12 intentos para el estado anterior y el tercer intento. Agrupando dos iniciaciones consecutivas, se comparan las pruebas en el mismo orden posterior al inicio.

| Operación | Tiempo de CPU P50 (antes del cambio → tercer intento) | Tiempo de CPU P95 | P50 incluyendo tiempo de espera | P95 incluyendo tiempo de espera |
| --- | ---: | ---: | ---: | ---: |
| Zoom | 5.0 → 4.2 | 8.20 → 6.75 | 20.10 → 20.00 | 34.85 → 36.05 |
| Desplazamiento | 4.7 → 4.0 | 7.45 → 4.45 | 20.05 → 19.90 | 37.35 → 40.45 |
| Rotación | 7.5 → 4.3 | 8.40 → 4.90 | 19.90 → 19.95 | 41.10 → 40.75 |

En todas las operaciones, el P50 y el P95 del tiempo de CPU se redujeron en los 12 conjuntos. El P95 que incluye el tiempo de espera muestra diferencias significativas entre intentos, en el desplazamiento, se redujo en 4 de los 12 conjuntos. La reducción del tiempo de CPU no implica necesariamente una reducción del tiempo de espera de la operación.

El píxel central pasó de 258.35 milisegundos a 254.15 milisegundos, el contorno central de 513.3 milisegundos a 506.9 milisegundos, y `idle` de 789.7 milisegundos a 785.5 milisegundos. Tanto el píxel central como el contorno mostraron reducción en 6 de los 12 conjuntos. La mejora en la visualización inicial no es consistente. En decodificación aislada, el tiempo pasó de 103.55 milisegundos a 91.75 milisegundos.

## Lo investigado en cada revisión y los cambios realizados

### Primer cambio — calcular en bloque la posición y orientación de los nombres de las calles

Al variar repetidamente la orientación entre 0,1° y 1,6° y medir el tiempo de cada tarea, la colocación de etiquetas tardó 5,2 ms por fotograma. Para orientar los nombres de las calles, la mediana fue de 1 957 llamadas individuales de JavaScript a WebAssembly. Seleccionar las figuras que se iban a mostrar llevó una media de 0,39 ms y seleccionar las teselas que se iban a solicitar, 0,24 ms.

También se ha considerado la opción de revisar la selección de formas y teselas, y primero se ha calculado la orientación de los nombres de las carreteras junto con la posición de las etiquetas. Las llamadas individuales han bajado a 0, y la disposición de las etiquetas se ha reducido a 1.6 milisegundos. Las mediciones por tipo de procesamiento incluyen el tiempo necesario para registrar las llamadas. En las tablas por operación, este registro se ha detenido.

### Segundo cambio — reducir las asignaciones de memoria al leer teselas

Al analizar el procesamiento de CPU durante la decodificación en Node.js, se observó que la creación del `BinaryReader` para lectura ocupaba el 17.93% de la muestra, la extracción de cadenas de bytes el 7.17% y la enumeración de campos el 6.18%. Por ello, se modificó la lectura para que una sola capa se lea con un único `BinaryReader`, omitiendo el proceso de cortar cadenas de bytes por cada entidad geográfica o lista de coordenadas. Al leer cada campo, se verifica el final de los datos y, si los datos se cortan a mitad de camino, se produce un error como se hacía anteriormente.

Al medir 28 teselas 45 veces con Node.js, la mediana disminuyó de 70.35 milisegundos a 52.60 milisegundos. La decodificación en el navegador pasó de 82.8 milisegundos en la primera ejecución a 84.4 milisegundos en la segunda, por lo que no se puede concluir que el navegador haya mejorado solo con este cambio.

### Tercer cambio — reducir la ordenación de etiquetas y el procesamiento de coordenadas de calles

Al ampliar el rango de rotación, se reordenaban en promedio unos 7,586 etiquetas por fotograma. El tiempo de reordenamiento fue de aproximadamente 1.43 milisegundos y la copia de posiciones y orientaciones de unos 0.5 milisegundos. Se clasificaron las etiquetas por prioridad en cada tesela y se reutilizaron las coordenadas y los vectores que indican la dirección perpendicular a la superficie del globo terráqueo, incluso cuando cambia el orden de las teselas. Las etiquetas de la misma prioridad mantienen el orden tradicional. Se utiliza memoria para mantener los datos reutilizables.

En este punto, la mediana del tiempo de CPU para la rotación se redujo de 7.2 ms a 4.4 ms. Sin embargo, persistía otra carga durante la visualización inicial, ya que había preparado 9,996 listas de coordenadas a lo largo de las formas de las carreteras para colocar los nombres en posiciones fijas. Se configuró para crearlos solo al primer uso con la opción de ajustar los nombres según las carreteras dentro de la pantalla (`placement: 'visible'`). En el primer renderizado al cambiar a esta configuración, se consume tiempo para crear las listas de coordenadas.

## Condiciones de medición y método de reproducción

El entorno de medición es Linux, Chrome 154, Core i9-9980XE, GeForce GTX 1660 Ti. La pantalla es de 800×600 píxeles, los edificios se renderizan en plano y se desactivó el terreno y el antialiasing. Para evitar la influencia de la red, se utilizó los mismos datos de registro `tokyo-bay.mvt` para todas las teselas. La distribución real de carreteras y nombres de lugares difiere de la ciudad real.

La altura inicial es de 4,200 metros y la inclinación es de 25 grados. El zoom cambia la altura en ±10%, el desplazamiento cambia la longitud en ±0.002 grados y la rotación cambia la orientación en ±12 grados. Se desactiva la interpolación de la vista y se espera el renderizado en cada fotograma. Se excluyen los primeros 16 fotogramas por operación y se suman los siguientes 48 fotogramas.

Se compararon 49 intentos, incluyendo los 5 intentos medidos a mitad del tercer intento. Las imágenes cuando el mapa estaba estático coincidieron todas. La mediana del número de candidatos de etiquetas al rotar ligeramente fue de 2,132 y la mediana del número de renderizados fue de 58, siendo idénticas en todos los intentos.

Se utilizaron Node.js 24.15.0 y Chromium capaz de mostrar pantallas. En el directorio raíz del árbol de trabajo donde se instalaron los paquetes dependientes, ejecute el siguiente comando.

```sh
MVT_TRIALS=5 MVT_RUN=sample node globe-map/tests/manual/measure-mvt.ts fixture city globe-map
```

[Programa de medición](../../globe-map/tests/manual/measure-mvt.ts) opera el navegador mediante Playwright MCP y guarda `trials.json` junto con capturas estáticas de cada ejecución en `artifacts/mvt-perf/<commit-id>-city-fixture-sample/`. Si se especifica el directorio `globe-map` del árbol de trabajo que se desea comparar como último argumento, se puede medir otro commit con el mismo programa.

| Etapa | Rama | Código objeto de medición |
| --- | --- | --- |
| Antes del cambio | `main` | `61455c9` |
| Primera vez | `feature/render-performance-1` | `6f3e1df` |
| Segunda vez | `feature/render-performance-2` | `4ad6515` |
| Tercera vez | `feature/render-performance-3` | `f667c52` |
