# Cadencia de los fotogramas y respuesta a las interacciones durante la carga de teselas vectoriales

En el mapa de una zona urbana, el tiempo de interrupción más largo de la actualización de la pantalla durante el desplazamiento se redujo de 80 milisegundos a 40 milisegundos con la mediana de 9 intentos. En el alejamiento, la reducción fue de 80 milisegundos a 40 milisegundos, y en la rotación, de 120 milisegundos a 40 milisegundos. El tiempo hasta que todas las teselas se alinean después de la rotación también se redujo aproximadamente 100 milisegundos.

Por otro lado, el momento en que las nuevas teselas se vuelven visibles por primera vez en cualquier operación se retrasó aproximadamente 20 milisegundos. Tampoco se observó una mejora consistente en la respuesta al realizar un desplazamiento nuevamente durante la carga.

## Mapas y operaciones comparados

[Mejoras anteriores](mvt-rendering-performance.md) han corregido el problema de que la precisión de los edificios cambiara en los lados izquierdo y derecho de un mapa inclinado. Esta vez comparamos `dab4c17` después de la corrección con `531a00c` de `feature/mvt-frame-pacing`. El proceso para igualar la precisión en ambos lados está presente en ambas versiones.

En Linux con Chrome 154, un Core i9-9980XE y una GeForce GTX 1660 Ti, usamos una resolución de 800×600 píxeles. Desactivamos el relieve, el antialiasing y la caché HTTP del navegador, y mostramos los edificios en plano. Obtuvimos teselas vectoriales reales (MVT) por HTTP desde un servidor de la red local.

En cada prueba se abre un mapa nuevo y se espera el evento `idle`, que indica que la carga y el renderizado se han estabilizado en el punto de partida. La vista inicial está a 136,8815° E y 35,167° N, a 4 200 m de altitud, con 25° de inclinación y 0° de orientación. Para alejar la vista, se sube a 16 800 m. Para desplazarla, se aumenta la longitud 0,08° hacia el este. Para rotarla, se fija la orientación en 90°.

- Las operaciones estándar utilizan una interpolación de la vista de 180 milisegundos y un desvanecimiento de las teselas de 300 milisegundos, midiendo cada una de 9 intentos.
- Las operaciones adicionales desactivan la interpolación y primero se instruye el 90% del desplazamiento. En el primer renderizado donde la vista cambia y se solicita la carga de nuevas teselas, se instruye el 10% restante. Se realizaron 6 intentos para cada una.
- El número de nuevas teselas realmente renderizadas en el destino del desplazamiento fue de 30 al hacer zoom out, 14 al hacer desplazamiento y 10 al rotar, tanto antes como después de la modificación. En las operaciones normales, se pudo obtener el tiempo de visualización de cada fotograma en los 54 intentos totales.

## Hasta que se vea el mapa en el destino del desplazamiento

La unidad de la tabla es milisegundos. La visualización inicial se mide desde el punto de inicio hasta `idle`, y las operaciones adicionales se miden desde la segunda instrucción hasta que aparece la perspectiva objetivo. El inicio del movimiento, la llegada de la vista y la primera nueva tesela son los tiempos desde cada instrucción normal hasta que los respectivos cambios son visibles por primera vez en la pantalla.

«Todas las teselas» mide el tiempo hasta que se muestran en destino todas las imágenes de la vista final. Durante un fundido cuentan las imágenes con opacidad superior a 0. «Visualización completa» mide el tiempo hasta que aparece en pantalla el fotograma que emite `idle` al terminar los fundidos y la preparación de las etiquetas. El «intervalo máximo» es la mayor diferencia entre los instantes de presentación de fotogramas consecutivos en cada prueba.

### Mediana

| Operación | Condiciones | Visualización inicial | Inicio del movimiento | Llegada al destino | Primera tesela nueva | Todas las teselas | Visualización completa | Intervalo máximo | Acción adicional |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Alejamiento | Antes del cambio | 1534.0 | 58.8 | 299.3 | 178.8 | 618.8 | 859.1 | 80.0 | 34.0 |
| Alejamiento | Después del cambio | 1270.2 | 58.7 | 238.7 | 198.8 | 618.6 | 898.6 | 40.0 | 41.5 |
| Desplazamiento | Antes del cambio | 1467.6 | 39.1 | 278.7 | 199.0 | 518.7 | 778.7 | 80.0 | 30.5 |
| Desplazamiento | Después del cambio | 1278.2 | 38.9 | 238.8 | 219.0 | 498.7 | 778.7 | 40.0 | 50.6 |
| Rotación | Antes del cambio | 1433.3 | 39.0 | 299.0 | 198.7 | 598.7 | 819.0 | 120.0 | 34.3 |
| Rotación | Después del cambio | 1261.7 | 38.7 | 238.5 | 219.2 | 498.5 | 778.6 | 40.0 | 36.2 |

Los objetivos provisionales para el desplazamiento se han cumplido: el inicio del movimiento y el intervalo máximo están dentro de los 50 milisegundos, todos las teselas dentro de los 700 milisegundos y la finalización de la visualización dentro de los 1,000 milisegundos. La operación adicional superó el objetivo de 50 milisegundos en 0.6 milisegundos. En comparación con el momento en que se inició la mejora anterior [en el punto anterior](mvt-rendering-performance.md), el intervalo máximo de desplazamiento se redujo de 200 milisegundos a 40 milisegundos y la finalización de la visualización de 1,399.4 milisegundos a 778.7 milisegundos.

### Resultados de las pruebas lentas

Percentil 95 (P95) para cada indicador. Se ordenan los valores de menor a mayor y se utiliza el rango correspondiente al 95% de las pruebas redondeado hacia arriba. Dado que en esta ocasión las operaciones normales fueron 9 pruebas por indicador y las operaciones adicionales 6 pruebas por indicador, todos coinciden con el valor máximo.

| Operación | Condiciones | Inicio del movimiento | Llegada al destino | Primera tesela nueva | Todas las teselas | Visualización completa | Intervalo máximo | Acción adicional |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Alejamiento | Antes del cambio | 59.3 | 339.2 | 218.5 | 638.8 | 898.5 | 80.0 | 38.2 |
| Alejamiento | Después del cambio | 59.2 | 259.2 | 238.7 | 738.7 | 1018.7 | 40.0 | 43.5 |
| Desplazamiento | Antes del cambio | 59.0 | 318.6 | 218.6 | 578.8 | 819.1 | 80.0 | 41.1 |
| Desplazamiento | Después del cambio | 58.7 | 278.7 | 258.7 | 619.0 | 899.0 | 40.0 | 53.0 |
| Rotación | Antes del cambio | 59.0 | 399.0 | 279.0 | 639.0 | 859.0 | 160.0 | 64.4 |
| Rotación | Después del cambio | 39.2 | 239.2 | 278.8 | 539.2 | 819.2 | 40.0 | 56.4 |

Aunque la mediana del tiempo hasta que todos las teselas se carguen al hacer zoom out es casi la misma, el tiempo de finalización de la visualización aumentó 39.5 milisegundos en mediana y 120.2 milisegundos en máximo. El desplazamiento también aumentó 79.9 milisegundos en el valor máximo de finalización de la visualización.

Continuando con las mediciones posteriores al cambio, se realizaron 3 intentos normales de medición con el mismo `18f2482` que el mapa original antes del cambio. Los intervalos máximos fueron 80 milisegundos para zoom out, 60 milisegundos para desplazamiento y 120 milisegundos para rotación. Todos son medianas.

## Procesamiento cuando la actualización de la pantalla se interrumpe

### Renderizado de teselas y actualización de la pantalla

[Programa de medición](../../globe-map/tests/manual/mvt-transition.ts) ahora también registra el intervalo de envío de comandos de renderizado de 2 fotogramas con el intervalo de visualización más largo. Restando el intervalo de envío al intervalo de visualización, se puede determinar cuánto ha aumentado el tiempo de espera hasta que aparece en la pantalla después del envío en comparación con el fotograma anterior. En los intentos con datos de hora de visualización faltantes, no se suman estas diferencias.

Al registrar por separado el desplazamiento anterior con mayor detalle, se observó que incluso con un intervalo de transmisión de 26.8 milisegundos, la actualización de la pantalla se retrasó 80 milisegundos. Durante ese tiempo, el procesamiento del Web Worker que dibuja las teselas ocupó aproximadamente 43 milisegundos del hilo de GPU del navegador. En la rotación, el tiempo máximo fue de aproximadamente 63 milisegundos. En un entorno de diagnóstico, al eliminar los contornos de los edificios, la suma del tiempo utilizado por el Worker en el hilo de GPU durante la rotación disminuyó de 351 milisegundos a 175 milisegundos. En los mapas normales, se mantienen los contornos de los edificios.

Por lo tanto, cuando el límite de [Worker](sources-and-layers.md) es de 3 o más, se especificaron configuraciones orientadas a la lectura en el Canvas donde se dibujan las teselas. [willReadFrequently](https://html.spec.whatwg.org/multipage/canvas.html) del estándar HTML es una indicación que sugiere optimización al navegador, y el método de renderizado real lo elige el navegador. Tras registrar detalladamente cada operación dos veces tras la modificación, en este entorno no apareció el proceso de renderizado del Worker en el mismo hilo de GPU.

En esta prueba de prototipo utilizando esta configuración con dos Worker fijos, el intervalo máximo de desplazamiento fue de 40 milisegundos (mediana), mientras que el tiempo necesario para que se cargaran todas las teselas fue de 718,7 milisegundos. Por ello, se estableció que si el número de procesadores lógicos reportados por el navegador es 8 o más, el máximo será de 4, y en otros casos, de 2. El límite de 8 se estableció para dejar margen tanto para la entrada como para la actualización de la pantalla incluso al renderizar 4 teselas simultáneamente. No se ha verificado la validez del límite en CPUs diferentes.

La mediana del tiempo acumulado de las llamadas para transferir las imágenes a WebGL aumentó de 0,4 a 46,0 ms al alejar la vista, de 0,4 a 18,1 ms al desplazarla y de 0,1 a 10,9 ms al rotarla. El coste de la transferencia y el tiempo hasta recibir la primera imagen nueva siguen siendo problemas pendientes.

La mediana de la cantidad de datos recibidos desde el servidor es de 4.31 MB para desplazamiento y 4.47 MB para rotación, manteniéndose igual antes y después del cambio. El zoom out pasó de 4.12 MB a 3.97 MB, y la mediana del número de procesos interrumpidos bajó de 3 a 2. El número de teselas de tesela padre nunca utilizadas tras la finalización es de mediana 0 para cualquier operación.

### El tiempo y la memoria necesarios para dibujar las mismas 6 teselas

Se solicitaron simultáneamente las mismas 6 teselas de la zona urbana y se midió el tiempo hasta que estuviera disponible la información necesaria para la imagen y la selección de entidades geográficas, realizando 10 mediciones. La tabla muestra el valor inicial y la mediana de las 9 mediciones posteriores. La memoria se monitorizó en el proceso de renderizado de Linux a través de `/proc` con un intervalo de 80 milisegundos, seleccionando el proceso con el valor máximo de la cantidad residente de memoria anónima (RssAnon). 1 MiB equivale a 1.048.576 bytes.

| Límite de Worker | Inicial (milisegundos) | Después del inicio (milisegundos) | Máximo de memoria residente (MiB) | Máximo de memoria anónima (MiB) |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 370.9 | 173.8 | 582.2 | 432.8 |
| 3 | 379.2 | 190.9 | 760.7 | 640.7 |
| 4 | 394.5 | 189.9 | 728.6 | 620.2 |

Con solo 6 teselas, 2 Workers fueron más rápidos. Con 4, el pico de memoria residente aumentó en 146,4 MiB. Medimos un proceso por configuración, incluido el trabajo del navegador y sin la memoria de GPU de otros procesos. En el mapa real, usar 4 Workers facilitó actualizar la pantalla mientras se dibujaban nuevas teselas.

### Colocación de etiquetas e imágenes de texto

Durante el desplazamiento, se reutilizan las opciones de nombres de lugares y estaciones filtradas por tesela, y al detenerse la vista, se evalúan todos los candidatos. Si la orientación tras la rotación y la altura del texto, junto con los márgenes, permiten identificar superposiciones con otros nombres, se omite la medición del ancho de carácter. En un ejemplo detallado de rotación, se pudieron reducir las mediciones de ancho de carácter de 2,697 a 1,489, manteniendo visibles 605 de los 15,016 candidatos dentro de la pantalla.

Cuando tras el desplazamiento se requieren muchas imágenes de texto, se utilizan inmediatamente las imágenes disponibles localmente y se crean hasta 32 nuevas imágenes por fotograma. Cuando cambia la vista o la tesela, se descartan las tareas pendientes en la posición anterior. No se notifica `idle` hasta que se completa la última imagen.

También se probó esperar solo el primer fotograma en pausa durante la carga. Dado que la mediana del desplazamiento aumentó a 58.6 milisegundos y el arrastre continuo a 71.4 milisegundos, esta opción no se adoptó.

## Entrada continua y remuestreo

Se enviaron 40 entradas a Chrome abierto con Playwright MCP a intervalos de 12 milisegundos. Se hizo zoom con la rueda, desplazamiento (pan) arrastrando y rotación arrastrando mientras se mantenía presionada la tecla Shift. Después de avanzar 28 veces, se movieron 12 veces en dirección opuesta.

El campo de entrada de la tabla muestra el tiempo transcurrido desde que se recibieron los eventos de cada una de las 3 pruebas hasta su visualización. Dado que el navegador agrupa múltiples entradas, el número de eventos recibidos varía entre pruebas. El retorno y la pequeña rotación son las medianas de la operación de volver al punto original y la operación de cambiar la orientación en 0.05 grados desde allí. No se registraron nuevas solicitudes durante la pequeña rotación. La unidad es milisegundos.

| Operación | Condiciones | Mediana de las entradas | P95 de las entradas | Máximo de las entradas | Retorno | Pequeña rotación |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Zoom | Antes del cambio | 75.3 | 113.2 | 143.2 | 117.5 | 90.4 |
| Zoom | Después del cambio | 74.3 | 114.3 | 132.2 | 127.7 | 89.1 |
| Desplazamiento | Antes del cambio | 48.3 | 76.2 | 93.3 | 106.9 | 88.9 |
| Desplazamiento | Después del cambio | 52.3 | 88.2 | 100.2 | 87.3 | 67.1 |
| Rotación | Antes del cambio | 84.3 | 137.2 | 149.2 | 98.7 | 69.9 |
| Rotación | Después del cambio | 48.2 | 71.2 | 96.2 | 76.7 | 57.9 |

Antes de la modificación, después de la modificación, después de la modificación, antes de la modificación: se midieron 6 pruebas adicionales por cada condición y 4 pruebas de entradas continuas. La siguiente tabla muestra solo las medianas de las remedidas.

| Operación | Acción adicional, antes | Acción adicional, después | Antes de la entrada continua | Después de la entrada continua |
| --- | ---: | ---: | ---: | ---: |
| Zoom | 36.4 | 41.1 | 97.8 | 74.2 |
| Desplazamiento | 34.0 | 36.7 | 67.2 | 66.3 |
| Rotación | 30.0 | 37.5 | 87.3 | 67.3 |

La entrada continua de rotación se reflejó más rápido en ambas comparaciones. El desplazamiento adicional fue inferior a 50 milisegundos en la remedición, pero no se puede afirmar que sea más rápido que antes del cambio. La diferencia en el arrastre continuo se invirtió según la comparación.

## Verificación de video y selección de entidades geográficas

Se grabaron tres operaciones separadas de la medición del tiempo. Los fotogramas intermedios son 9 de zoom out, 9 de desplazamiento y 8 de rotación. No se detectó la exposición de la superficie terrestre ni la reaparición de la pantalla de inicio. Al desplazarse mucho, el área que usa el mapa más grueso disponible a mano se ve casi monocromática hasta que llegan las nuevas imágenes.

Se verificaron los edificios tanto en la esquina inferior izquierda (lado de la ciudad de Kiyosu) como en la esquina inferior derecha (lado de Yada y Kachigawa) después del zoom out. La grabación tras la finalización de la visualización se redujo a 80×60 píxeles, y la diferencia absoluta promedio de cada componente RGB comparada con el estado anterior fue, en el rango de 0 a 255, 0.85, 1.33 y 1.25 respectivamente. La grabación también está sujeta a la influencia de la compresión. En otra prueba de navegador, se verificaron los resultados de la selección de imágenes de carretera, nombres de carretera y edificios, tanto sin usar Worker como con 2 o 4 Workers.

## Reproducción

Ejecutamos [Programa de medición](../../globe-map/tests/manual/measure-mvt.ts) en la raíz del árbol de trabajo compilado. La ruta de destino es `artifacts/mvt-perf/`. Se separan las mediciones normales y los registros detallados.

```sh
export MVT_SERVER_URL=http://baseserver2.kekyo.work:8081/osm
driver=globe-map/tests/manual/measure-mvt.ts
MVT_TRIALS=9 MVT_RUN=move node "$driver" transition city globe-map 300 180
MVT_TRIALS=6 MVT_FOLLOWUP=1 MVT_RUN=follow node "$driver" transition city globe-map 300 0
MVT_TRIALS=3 MVT_GESTURES=1 MVT_RUN=inputs node "$driver" transition city globe-map 300 0
MVT_TRIALS=1 MVT_VIDEO=1 MVT_RUN=video node "$driver" transition city globe-map 300 180
MVT_TRIALS=1 MVT_DISPLAY_TRACE=1 MVT_RUN=trace node "$driver" transition city globe-map 300 180
MVT_TRIALS=10 MVT_RECORD=1 MVT_RUN=tiles node "$driver" tile city globe-map
for count in 2 3 4
do
  MVT_TRIALS=10 MVT_WORKERS=$count MVT_RUN=tile-$count node "$driver" tile city globe-map
done
```
