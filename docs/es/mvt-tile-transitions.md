# Latencia de las interacciones al cargar nuevas teselas vectoriales

Al desplazar el mapa en reposo hacia el este, el primer movimiento tardó 78,6 ms en aparecer y el mapa tardó 1 319,3 ms en estabilizarse en el destino. Al repetir el desplazamiento durante la carga, la segunda acción tardó 228,8 ms en reflejarse en pantalla. Son las medianas obtenidas con teselas vectoriales (MVT) de un servidor de la red local.

En la [medición anterior](rendering-performance.md), se midieron cada operación moviendo ligeramente la vista y registrando 48 fotogramas por operación. Al repetir el mismo procedimiento verificando el número de solicitudes de teselas dos veces, se solicitó 2 teselas con zoom y 3 con rotación durante la preparación previa a la medición. Durante la medición, no hubo solicitudes de obtención en ninguna de las dos ocasiones para todas las operaciones.

## Desde el punto de inicio hasta el destino

Se recreó el mapa para cada operación y se solicitaron 28 teselas en el punto de inicio. Tras finalizar la carga y el renderizado, y recibir el evento `idle` que indica que el mapa se ha detenido, se realizó una de las siguientes operaciones.

- Para alejar la vista, aumentamos la altitud de 4 200 a 16 800 metros.
- En el desplazamiento (pan), la longitud se modificó 0.08 grados hacia el este.
- En la rotación, la orientación se cambió desde 0 grados hasta 90 grados.

Medimos desde la llamada a `setView` para cambiar la perspectiva hasta el momento en que Chromium reportó la visualización de cada fotograma. No se incluye el tiempo hasta que la entrada del ratón o el toque llega a la aplicación. El tiempo de desplazamiento de la perspectiva (interpolación) está configurado en 180 milisegundos y el tiempo de transición gradual de las teselas (fade) en 300 milisegundos.

Las siguientes dos tablas muestran la mediana de 9 mediciones por operación. La unidad de tiempo es milisegundos para todos los valores siguientes.

| Operación | Inicio del movimiento | Llegada al destino | Todas las teselas | Visualización completa | Intervalo máximo entre fotogramas |
| --- | ---: | ---: | ---: | ---: | ---: |
| Alejamiento | 78.5 | 298.4 | 559.0 | 818.5 | 80 |
| Desplazamiento | 78.6 | 458.5 | 1,098.8 | 1,319.3 | 200 |
| Rotación | 78.9 | 398.8 | 999.2 | 1,158.9 | 220 |

«Todas las teselas» marca el momento en que empiezan a usarse en la vista de destino todas las teselas del fotograma final. Las teselas en transición cuentan cuando su opacidad supera 0. No medimos la cobertura por píxel. «Visualización completa» corresponde al instante en que se presenta el fotograma que emite `idle`, una vez terminados los fundidos y la carga de las zonas vecinas. El intervalo máximo es la mayor diferencia entre los instantes de presentación de dos fotogramas consecutivos en cada prueba.

## Visualización de nuevas teselas

El número de nuevas solicitudes es el número de teselas que no se solicitaron en el punto de inicio. Se cuentan también las teselas necesarias únicamente durante el desplazamiento, excluyendo duplicados en las mismas coordenadas. Las pruebas en las que no se usó ninguna tesela nueva en el punto de destino se consideran errores.

Para los nuevos teselas utilizados en el desplazamiento, medimos desde el inicio de la operación hasta que se muestra la primera tesela, y hasta que se completa la imagen de la última tesela. Después de que se genera la imagen, tarda más tiempo en reflejarse en el mapa y mostrarse en la pantalla.

| Operación | Número de nuevas solicitudes | Nuevas teselas usadas en destino | Primera tesela visible | Última imagen lista |
| --- | ---: | ---: | ---: | ---: |
| Alejamiento | 44 | 19 | 218.7 | 435.8 |
| Desplazamiento | 20 | 14 | 458.5 | 1,020.9 |
| Rotación | 14 | 10 | 398.8 | 886.4 |

## Acción adicional durante la carga

Se desactivó la interpolación de la vista y se especificó inicialmente el 90% del desplazamiento. En el primer fotograma en el que la vista se movió y comenzó la carga de teselas, se verificó que estuvieran cargándose y se especificó el 10% restante. La tabla muestra el tiempo desde la segunda llamada a `setView` hasta que aparece la vista de destino. Se realizaron 6 mediciones por operación.

| Operación | Mínimo | Mediana | Máximo |
| --- | ---: | ---: | ---: |
| Alejamiento | 39.7 | 57.4 | 177.4 |
| Desplazamiento | 208.3 | 228.8 | 264.8 |
| Rotación | 39.6 | 50.0 | 97.1 |

Todos los desplazamientos superaron los 200 milisegundos. De ellos, en 3 ocasiones, solo con el descodificado de teselas y el renderizado de imágenes, entre la operación adicional y el envío de la orden de renderizado de la siguiente vista, se tardaron entre 128.1 y 178.2 milisegundos.

## Desglose de los intervalos donde el renderizado se interrumpió

De las 9 mediciones de operaciones normales, se midió el intervalo más largo entre que la aplicación terminó de enviar un comando de renderizado y terminó de enviar el siguiente comando de renderizado. Se distingue del intervalo de actualización de la pantalla porque el navegador puede devolver el mismo momento de visualización para varios fotogramas.

El proceso de decodificación incluye la lectura de cada capa MVT y el almacenamiento de coordenadas, entre otros. El renderizado de las teselas incluye el dibujo del mapa en el Canvas y la preparación de candidatos para etiquetas. Ambos son tiempos procesados de forma síncrona en el hilo principal. No incluye los tiempos de espera de la comunicación ni de la conversión de imágenes mediante `createImageBitmap`.

| Operación | Intervalo de transmisión más largo | Decodificación | Renderizado de teselas | Proporción ocupada por los dos procesos |
| --- | ---: | ---: | ---: | ---: |
| Alejamiento | 96.1 | 37.7 | 34.8 | 73.9% |
| Desplazamiento | 179.5 | 21.2 | 129.9 | 93.1% |
| Rotación | 199.3 | 48.1 | 124.4 | 89.5% |

Calculamos los tiempos y el porcentaje en cada prueba y tomamos la mediana de cada columna. Por eso, al sumar los tiempos de decodificación y renderizado de la tabla y dividirlos por el intervalo, se obtiene un porcentaje distinto del indicado. Desde el inicio del desplazamiento hasta que se completó la visualización, la mediana de las 9 pruebas fue de 635,4 ms para renderizar las teselas y de 239,9 ms para decodificarlas.

## Influencia de la fuente de distribución de las teselas y la configuración de visualización

Se comparó el tiempo hasta la finalización de la visualización cambiando la fuente de distribución o la configuración en el mismo punto. La primera fila es la mediana de 9 intentos, y las demás son la mediana de 3 intentos cada una. En la distribución local, se almacenaron 100 teselas obtenidas desde un servidor LAN en la memoria local y se devolvieron mediante HTTP. Para la comparación, también se midió el caso en que se usaba repetidamente la pequeña tesela vectorial `tokyo-bay.mvt` con todas las coordenadas, igual que en la vez anterior.

| Condiciones | Alejamiento | Desplazamiento | Rotación |
| --- | ---: | ---: | ---: |
| Obtener teselas reales en LAN | 818.5 | 1,319.3 | 1,158.9 |
| Distribuir teselas reales localmente | 846.2 | 1,359.2 | 1,159.3 |
| Usar repetidamente teselas pequeñas | 819.1 | 858.9 | 759.1 |
| Deshabilitar solo el fade en LAN | 569.1 | 1,178.8 | 1,058.5 |
| Deshabilitar solo la interpolación en LAN | 678.6 | 1,439.3 | 1,198.6 |
| Deshabilitar interpolación y fade en LAN | 388.3 | 1,242.8 | 1,058.5 |
| Obtener desde LAN con el código anterior (`61455c9`) | 898.5 | 1,445.6 | 1,171.8 |

Aunque se distribuyan teselas reales localmente, el intervalo de visualización más largo fue de 200 milisegundos con desplazamiento y de 220 milisegundos con rotación. Incluso deshabilitando tanto la interpolación como el fade, el mismo intervalo se mantuvo. No se realizaron mediciones para aislar únicamente el tiempo de respuesta del servidor. El tiempo de finalización de la visualización del desplazamiento mostró una variabilidad de 1,177.0 a 1,619.2 milisegundos con la configuración habitual, por lo que no se puede juzgar la mejora basándose únicamente en la diferencia de la mediana respecto a la configuración anterior.

Lo que queremos verificar con prioridad mediante desplazamiento y rotación es la capacidad de reflejar la siguiente perspectiva mientras se están dibujando las teselas que llegan de forma continua. Por ejemplo, se pueden considerar métodos para limitar el número de teselas a procesar en un fotograma, o para omitir el renderizado de las teselas que ya no son necesarias cuando cambia la perspectiva. Aunque la aplicación de las operaciones adicionales pueda ser más rápida, existe la posibilidad de que el mapa tarde más en completarse, por lo que es necesario comparar ambos tiempos.

## Procedimiento de reproducción

Se midió en Linux, Node.js 24.15.0, Chrome 154, Core i9-9980XE, GeForce GTX 1660 Ti. La pantalla es de 800×600 píxeles, el punto de inicio está en 136.8815° Este, 35.167° Norte, con una inclinación de 25°. Los edificios se renderizan en plano, y se desactivó el terreno y el antialiasing. No se usa el caché HTTP del navegador, pero se habilita el caché dentro del mapa.

El código del mapa medido es `feature/render-performance-3` (`3d763f9`). Ampliamos el [programa de medición](../../globe-map/tests/manual/measure-mvt.ts) en `feature/mvt-tile-transitions`. Preparamos los paquetes dependientes y un Chromium capaz de mostrar la pantalla, ejecutándolo desde la raíz del árbol de trabajo.

`MVT_SERVER_URL` especifica la URL de un TileJSON que indica el destino de distribución de las teselas. Si no se especifica, se utiliza una pequeña tesela local.

```sh
export MVT_SERVER_URL=http://baseserver2.kekyo.work:8081/osm
MVT_TRIALS=3 MVT_RUN=normal node globe-map/tests/manual/measure-mvt.ts transition city globe-map 300 180
MVT_TRIALS=3 MVT_RUN=follow MVT_FOLLOWUP=1 node globe-map/tests/manual/measure-mvt.ts transition city globe-map 300 0
```

El último argumento es el tiempo de interpolación para el desvanecimiento y la perspectiva. `MVT_TRIALS` es el número de intentos por operación, y el orden de ejecución de las 3 operaciones cambia cada vez. `MVT_RUN` es el nombre para separar y guardar los resultados. Con `MVT_VIDEO=1` se puede grabar. Los intentos grabados se han excluido de este resumen.

En `artifacts/mvt-perf/` se guardan los tiempos de cada prueba en `trials.json`, las coordenadas solicitadas y el contenido dibujado en cada fotograma en `observations-*.json` y los instantes de presentación de Chromium en `timeline.json`. Si no se puede obtener un instante, se guarda `null`. En estas 99 pruebas se obtuvieron los tiempos de presentación de los 2 179 fotogramas.
