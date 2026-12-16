# Tiempo de respuesta y de visualización al cargar nuevas teselas vectoriales

Al desplazar hacia el este el mapa de una zona urbana, el tiempo hasta que se observa el primer movimiento se redujo de 79 ms a 39 ms, y el tiempo hasta que se completa el mapa del destino se redujo de 1.399 ms a 779 ms. También se redujo el tiempo de reflejo del desplazamiento añadido durante la carga, de 190,4 ms a 30,5 ms. Todos son medianas en este entorno.

Mejoramos el procesamiento de las teselas vectoriales (MVT) en tres fases. La siguiente tabla muestra los resultados del desplazamiento. La unidad es milisegundos, salvo indicación especial.

| Indicador | Al inicio | Primera vez | Segunda vez | Tercera vez | Objetivo provisional | Resultado |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Hasta que se observa el primer movimiento | 78.9 | 78.8 | 59.0 | 39.1 | ≤ 50 | Logrado |
| Respuesta a una segunda acción durante la carga | 190.4 | 175.3 | 93.9 | 30.5 | ≤ 50 | Logrado |
| Intervalo máximo entre fotogramas | 200 | 260 | 180 | 80 | ≤ 50 | No alcanzado |
| Hasta que todas las teselas se carguen | 1,179.4 | 1,059.2 | 738.4 | 518.7 | ≤ 700 | Logrado |
| Hasta completar la visualización | 1,399.4 | 1,279.4 | 998.8 | 778.7 | ≤ 1000 | Logrado |

El intervalo de visualización más largo se calculó por intento como el tiempo más largo hasta la siguiente actualización de la pantalla. Comparando dos fotogramas en el tercer desplazamiento donde se produjo este intervalo, el intervalo entre el envío de comandos de renderizado fue de 22.2 milisegundos (mediana). Durante ese tiempo, el decodificado y almacenamiento de teselas realizado en el hilo principal tardó 1.2 milisegundos, y el renderizado de teselas tardó 0 milisegundos.

Por ejemplo, en el cuarto intento, aunque el intervalo de envío fuera de aproximadamente 24 milisegundos, el tiempo de espera desde el envío hasta la visualización aumentó de 16 a 72 milisegundos, y el intervalo de visualización llegó a 80 milisegundos. El desglose del procesamiento dentro del navegador y el tiempo de espera de la GPU no está confirmado.

## Condiciones de comparación

Se midió nuevamente la versión anterior bajo las mismas condiciones que en la [investigación de la carga previa de teselas](mvt-tile-transitions.md). El entorno de ejecución es Linux, Chrome 154, Core i9-9980XE, GeForce GTX 1660 Ti, 800×600 píxeles. El relieve y el antialiasing están desactivados, y los edificios se muestran en plano. Se obtuvieron teselas reales mediante HTTP desde un servidor dentro de la red LAN, sin utilizar el caché HTTP del navegador, pero con el caché del mapa habilitado.

En cada prueba se abre un mapa nuevo y se espera el evento `idle`, que indica que la carga y el renderizado se han estabilizado en el punto de partida. La vista inicial está a 136,8815° E y 35,167° N, a 4 200 m de altitud, con 25° de inclinación y 0° de orientación. Para alejar la vista, se sube a 16 800 m. Para desplazarla, se aumenta la longitud 0,08° hacia el este. Para rotarla, se fija la orientación en 90°.

- Normalmente, la interpolación de la vista es de 180 milisegundos y el desvanecimiento de las teselas es de 300 milisegundos, midiendo cada operación en 9 pruebas.
- La operación de adición desactiva la interpolación e indica inicialmente el 90% del desplazamiento. En el primer renderizado donde cambia la perspectiva, se solicita y carga un nuevo tesela, indicando el 10% restante, y se midieron seis ensayos cada uno hasta que se muestra la perspectiva objetivo.
- El punto de partida es el momento en que se llamó a `setView`. Se utiliza el momento de visualización reportado por el navegador, si no se puede obtener el momento, se marca como dato faltante. Las mediciones utilizando eventos de entrada reales se muestran en la segunda parte.

Las teselas solicitadas no en el punto de inicio, sino en el destino, se denominan teselas nuevas. Si todas las imágenes necesarias para la visualización final se han añadido al renderizado desde la perspectiva del destino, se considera «todas las teselas». Si se ha mostrado el fotograma que notifica `idle` tras finalizar el desvanecimiento y la disposición de etiquetas, se considera «visualización completada». Durante el desvanecimiento, se cuentan las imágenes cuya opacidad supera 0.

| Etapa | Rama | Commit medido | Reducción del tiempo de visualización completada del desplazamiento (comparado con la anterior / comparado con el inicio) |
| --- | --- | --- | ---: |
| Al inicio | `feature/mvt-tile-transitions` | `70bb06d` | — |
| Primera vez | `feature/mvt-demand` | `77f5b4f` | 120.0 / 120.0 |
| Segunda vez | `feature/mvt-canvas` | `3fc4ac6` | 280.6 / 400.6 |
| Tercera vez | `feature/mvt-workers` | `dab4c17` | 220.1 / 620.7 |

## Resultados por operación

En la visualización inicial, se midió desde la apertura del mapa hasta el `idle` del punto de inicio. «Primera tesela nueva» es el momento en que la primera tesela nueva apareció en la pantalla, e «Imagen completada» es el momento en que se terminó de crear la última imagen nueva. Cada columna muestra la mediana.

| Operación | Etapa | Visualización inicial | Inicio del movimiento | Llegada al destino | Primera tesela nueva | Imagen completada | Todas las teselas | Visualización completa | Intervalo máximo | Acción adicional |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Alejamiento | Al inicio | 2,081.4 | 79.2 | 318.5 | 199.5 | 445.1 | 559.2 | 859.5 | 80 | 87.6 |
| | Primera vez | 1,904.7 | 79.0 | 339.0 | 319.2 | 650.6 | 739.2 | 999.2 | 100 | 48.4 |
| | Segunda vez | 1,873.6 | 79.1 | 319.0 | 299.1 | 588.3 | 698.5 | 939.1 | 120 | 43.5 |
| | Tercera vez | 1,534.0 | 58.8 | 299.3 | 178.8 | 477.1 | 618.8 | 859.1 | 80 | 34.0 |
| Desplazamiento | Al inicio | 1,996.9 | 78.9 | 459.3 | 459.3 | 1,067.6 | 1,179.4 | 1,399.4 | 200 | 190.4 |
| | Primera vez | 1,948.1 | 78.8 | 339.4 | 339.4 | 1,004.0 | 1,059.2 | 1,279.4 | 260 | 175.3 |
| | Segunda vez | 1,975.6 | 59.0 | 358.7 | 358.7 | 663.6 | 738.4 | 998.8 | 180 | 93.9 |
| | Tercera vez | 1,467.6 | 39.1 | 278.7 | 199.0 | 408.4 | 518.7 | 778.7 | 80 | 30.5 |
| Rotación | Al inicio | 1,925.9 | 78.6 | 418.6 | 418.6 | 951.6 | 1,079.4 | 1,239.5 | 220 | 63.2 |
| | Primera vez | 2,016.7 | 79.0 | 478.6 | 478.6 | 991.7 | 1,118.6 | 1,299.4 | 320 | 250.7 |
| | Segunda vez | 1,795.2 | 78.7 | 398.7 | 399.2 | 640.9 | 819.2 | 978.9 | 220 | 264.9 |
| | Tercera vez | 1,433.3 | 39.0 | 299.0 | 198.7 | 413.6 | 598.7 | 819.0 | 120 | 34.3 |

El alejamiento comenzó y la aplicación de las operaciones de adición se aceleró. El momento en que se completó la unión de todas las teselas fue 59.6 milisegundos más lento que al inicio, mientras que el tiempo de visualización completa es casi el mismo. Más adelante se explicará el impacto de los cambios en el área de renderizado en el destino y en el nivel de detalle de los edificios.

La siguiente son las métricas del lado lento. Los valores de medición se ordenan en orden ascendente y el percentil 95 redondeado hacia arriba se denomina P95. Con 6 y 9 pruebas, P95 coincide con el valor máximo.

| Operación | Etapa | Inicio del movimiento | Acción adicional | Intervalo máximo | Todas las teselas | Visualización completa |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Alejamiento | Al inicio | 98.9 | 197.7 | 6,140 | 599.5 | 6,959.2 |
| | Primera vez | 139.0 | 84.9 | 140 | 839.0 | 1,099.0 |
| | Segunda vez | 118.4 | 64.3 | 200 | 798.8 | 1,038.8 |
| | Tercera vez | 59.3 | 38.2 | 80 | 638.8 | 898.5 |
| Desplazamiento | Al inicio | 99.4 | 215.0 | 360 | 1,478.9 | 1,718.9 |
| | Primera vez | 79.4 | 435.7 | 6,160 | 1,238.8 | 7,418.5 |
| | Segunda vez | 79.4 | 118.3 | 260 | 799.4 | 1,039.4 |
| | Tercera vez | 59.0 | 41.1 | 80 | 578.8 | 819.1 |
| Rotación | Al inicio | 99.4 | 74.9 | 6,160 | 1,239.2 | 7,474.7 |
| | Primera vez | 98.8 | 367.1 | 400 | 1,298.6 | 1,478.6 |
| | Segunda vez | 98.7 | 304.3 | 260 | 878.7 | 1,019.2 |
| | Tercera vez | 59.0 | 64.4 | 160 | 639.0 | 859.0 |

En algunos intentos, el momento de visualización del fotograma final se registró aproximadamente 6.2 segundos después de `idle`. Se incluye tal cual en la tabla anterior. También hubo un caso durante el tercer intento (`6fd2ed6`) con rotación. No se ha identificado la causa y no se puede determinar si se resolverá en la versión final.

Se reordenó el orden de ejecución a 3ª, 2ª, 1ª y al inicio, midiendo tanto las operaciones normales como las de adición, dos veces cada una. El tiempo de finalización del desplazamiento fue de 809.0, 908.9, 1,318.7 y 1,248.9 milisegundos respectivamente, mientras que la operación de adición tardó 43.1, 53.8, 97.9 y 197.7 milisegundos. La reducción en la 3ª ejecución se reprodujo. En ocasiones, con solo la 1ª ejecución, el tiempo de finalización puede ser más lento que al inicio. En el momento de medir la 3ª ejecución en orden inverso, aún persistía la diferencia lateral de edificios mencionada más adelante. Las operaciones normales son `cabde22` y las de adición son `2caf658`.

## Primer cambio — generar menos imágenes que no llegan a mostrarse

Se denomina padre a la tesela más gruesa que contiene el rango de una tesela, y hijo a la tesela que dibuja esa parte con más detalle. El padre que nunca se usaba en el destino estaba retrasando el renderizado del hijo y las siguientes operaciones.

Por lo tanto, no se solicitan padres adicionales en el rango donde se puede mantener la visualización con las imágenes locales, y se reevalúa si el padre es necesario cuando llega el hijo. Se continúa solicitando para las teselas del nivel de zoom especificado y los padres para rellenar los espacios vacíos. Tras la recepción, se priorizan las ubicaciones sin imágenes de reemplazo, procesándolas en orden de proximidad al centro de la pantalla. Si cambia el punto de vista durante el proceso, se interrumpen las operaciones de cualquier vista que ya no se utilice.

| Operación | Número de nuevas solicitudes | Número completado pero no utilizado | De ellas, teselas superiores | Tiempo gastado en imágenes no utilizadas | Número de interrupciones |
| --- | ---: | ---: | ---: | ---: | ---: |
| Alejamiento | 42.5 → 32 | 13 → 1 | 12 → 0 | 110.4 → 7.7 | 8.5 → 3 |
| Desplazamiento | 20 → 14 | 4 → 0 | 4 → 0 | 62.0 → 0.0 | 0 → 0 |
| Rotación | 14 → 10 | 3.5 → 0 | 3.5 → 0 | 84.8 → 0.0 | 0 → 0 |

Esta tabla solo resume las pruebas que registraron el procesamiento por tesela. La izquierda de la flecha muestra la mediana de las 2 pruebas anteriores a la modificación, y la derecha la mediana de las 9 pruebas posteriores a la modificación. El procesamiento de teselas en el hilo principal tras la notificación de interrupción tiene una mediana de 0 milisegundos tanto antes como después, por lo que aquí no se pudo confirmar ninguna reducción.

Los datos recibidos mediante desplazamiento disminuyeron de 5.15 MB a 4.31 MB. Las nuevas teselas añadidas al renderizado al hacer zoom out fueron 19 antes de la modificación y 27 después. Disminuyó la oportunidad de reutilizar padres pre-renderizados en el punto de inicio, lo que ralentizó la finalización de la visualización del zoom out y la rotación. Incluso con desplazamiento, al renderizar múltiples imágenes consecutivamente, el intervalo de visualización más largo aumentó de 200 milisegundos a 260 milisegundos.

## Segundo cambio — reducir el coste de dibujar los contornos de los edificios

En todas las pruebas se usaron las mismas 6 teselas reales de la zona urbana. En el nivel de zoom 14, X está entre 14424 y 14426, Y entre 6478 y 6479, con un total de 1,987,898 bytes, 14,359 entidades geográficas y 4,020 candidatos de etiquetas. Se excluyeron la comunicación y la selección de teselas de las mediciones, y se comparó la mediana de las 9 veces restantes (excluyendo la primera) de 10 pruebas.

Al medir por separado el renderizado, el proceso de agrupar los contornos de los edificios ocupó 61,193 iteraciones en una sola medición, totalizando 295.5 milisegundos. En contraste, el cálculo del área de los edificios tardó 11.4 milisegundos, el proceso de dibujar líneas como carreteras se ejecutó 1,525 veces en 2.1 milisegundos, y la extracción de segmentos para colocar nombres de carreteras se realizó 268 veces en 0.6 milisegundos. Dado que la medición de los desgloses añade carga de registro, en la siguiente comparación se omitió el registro.

| Implementación | Tiempo de ejecución de 6 teselas | De las cuales, renderizado | Aumento del heap del hilo principal (MB) |
| --- | ---: | ---: | ---: |
| Al finalizar la primera ejecución | 481.6 | 382.8 | 48.3 |
| Crear la forma de selección cuando sea necesario | 509.9 | 415.9 | 46.5 |
| Omitir el procesamiento de duplicación de contornos cortados en los bordes de la tesela | 372.6 | 273.4 | 51.4 |
| Usar ambos de los anteriores | 371.2 | 273.1 | 46.7 |
| Usar ambos y agrupar 128 contornos cada vez | 287.5 | 184.6 | 58.1 |
| Se combinan y se agrupan en grupos de 32 contornos | 226.1 | 142.3 | 46.5 |

El incremento de la pila se calculó restando el valor inicial del valor máximo observado durante el procesamiento. Se considera que 1 MB equivale a 1,000,000 bytes.

Para reducir la carga de añadir contornos uno a uno en rutas de dibujo largas, se adoptó un método que crea grupos de 32 contornos y luego los combina. Se mantiene el orden de los rellenos por color y del borde exterior. En la determinación de clics, se restaura la forma del edificio correspondiente a partir de la lista de coordenadas común. En pruebas con 400 edificios, el número de veces que se especificaba el punto inicial del contorno disminuyó de 1,600 a 802. El tiempo acumulado de renderizado durante desplazamientos reales también disminuyó de 615.5 milisegundos a 278.7 milisegundos.

Se detuvieron en prototipo las otras 3 propuestas. La siguiente tabla muestra dos conjuntos de mediciones con el orden cambiado. El tiempo es la suma de 6 imágenes, y la memoria es el mismo incremento de pila que arriba.

| Condiciones | Tiempo requerido (dirección directa / inversa) | Incremento (MB, dirección directa / inversa) | Razón de la decisión |
| --- | ---: | ---: | --- |
| Método de renderizado adoptado | 239.1 / 249.4 | 47.5 / 47.0 | Criterio de comparación |
| Guardar el alcance de las entidades geográficas durante el decodificado | 231.0 / 209.1 | 49.5 / 49.4 | Aumenta aproximadamente 2 MB y el tiempo que ocupa el cálculo del alcance original es corto |
| Agrupar carreteras que no se superponen | 203.9 / 235.8 | 53.7 / 50.7 | En el experimento solo con carreteras, el número de trazados de líneas bajó de 1,000 a 32, pero el tiempo requerido subió de 1.0 milisegundos a 1.1 milisegundos |
| Preparar la imagen de fondo antes de preparar los nombres de las carreteras | 238.1 / 235.5 | 50.4 / 49.5 | No se pudo verificar la ventaja de un tiempo de recorte corto y mostrar el fondo y los nombres de las carreteras por separado. |

## Tercer cambio — procesar la entrada y renderizar las teselas en paralelo

### Dividir en intervalos el procesamiento de teselas

Se ha establecido un límite superior para el tiempo de procesamiento de teselas en el hilo principal, que abarca todas las vistas que utilizan la misma fuente. Inmediatamente después de la actualización de la vista, se fijó como referencia de 5 milisegundos, y tras 80 milisegundos, de 12 milisegundos. Se verifica el tiempo transcurrido y la presencia de interrupciones para cada corte de capa o grupo de entidades geográficas. Al reanudar, aunque la ubicación de las coordenadas cambie debido a la expansión de la memoria, se utiliza una nueva referencia y no se muestran las imágenes en proceso de renderizado.

Al registrar un desplazamiento en detalle, se suspendió el renderizado 69 veces y se mantuvieron simultáneamente un máximo de 3 Canvas. El tiempo total de espera fue de 1,124 milisegundos. El tiempo de espera simultánea de múltiples teselas también se ha incluido para cada una. Al dividir el procesamiento, se pudo reflejar el desplazamiento adicional más rápido, pero el final de todas las imágenes se retrasó.

### Número de Web Workers y distribución

Los Web Workers pueden ejecutar procesos en paralelo con el hilo principal que actualiza la pantalla. Los arrays de bytes recibidos se mantienen en caché y se pasan al Worker como copias. Lo que el Worker utiliza para el renderizado de fondo es el `OffscreenCanvas`, que es un área de renderizado fuera de la pantalla. El hilo principal recibe imágenes y arrays de coordenadas, candidatos para etiquetas y números de contornos de edificios, y los utiliza para la selección de entidades geográficas y la disposición de etiquetas. Las propiedades de las entidades geográficas se leen según sea necesario.

El siguiente es el resultado de solicitar simultáneamente las mismas 6 teselas. A diferencia de la comparación de la segunda vez, se mide desde la fuente real hasta que la imagen y la información de selección están completas a partir de los datos recibidos. El tiempo de inicio es el valor máximo del tiempo de inicio del Worker observado en la primera solicitud. Para la primera vez y el inicio, el resto son las medianas de las 9 solicitudes siguientes.

| Distribución | Primera vez | Inicio | Después del inicio | Procesamiento en el hilo principal | Transmisión y recepción | Máximo de heap (MB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| División en el hilo principal | 691.2 | — | 277.2 | 238.5 | 0.0 | 138.7 |
| 1 Worker, solo decodificación | 803.5 | 53.6 | 311.1 | 137.2 | 163.2 | 149.8 |
| 1 Worker, incluido el renderizado | 634.8 | 63.4 | 267.7 | 3.6 | 44.1 | 44.9 |
| 2 Workers, incluido el renderizado | 632.5 | 65.7 | 187.0 | 3.7 | 46.0 | 44.9 |

El procesamiento principal mide el tiempo observado para decodificar, almacenar las coordenadas y renderizar. El envío y recepción abarca el tiempo de ida y vuelta desde la preparación del envío hasta la recepción, e incluye el tiempo de espera de ejecución. Ambos son acumulativos por tesela, como avanzan en paralelo, la suma no coincide con el tiempo total requerido. Se pasaron 6 copias al Worker, con un tamaño de 1,987,898 bytes, y se devolvieron 11,498,136 bytes de columnas de coordenadas. Si solo se traslada la decodificación, la transferencia de atributos y otros datos es pesada, al trasladar también el renderizado, esta carga disminuye.

El máximo del heap es el valor máximo del heap de JavaScript observado desde el hilo principal. Para investigar la carga incluyendo los Workers, se reejecutó la configuración de 4 en orden inverso. Se leyó el uso de memoria en `/proc` de Linux para cada proceso de renderizado de Chrome con un intervalo de 80 milisegundos, seleccionando el proceso con la mayor cantidad de memoria anónima residente (RssAnon). La siguiente tabla muestra el máximo de la memoria residente total de ese proceso (VmHWM) y el máximo de RssAnon observado. La unidad es 1 MiB = 1,048,576 bytes.

| Distribución | Tiempo de ejecución de 6 teselas | Máximo de memoria residente (MiB) | Máximo de memoria anónima (MiB) |
| --- | ---: | ---: | ---: |
| División en el hilo principal | 241.9 | 397.5 | 276.5 |
| 1 Worker, solo decodificación | 306.5 | 511.3 | 391.1 |
| 1 Worker, incluido el renderizado | 269.2 | 368.6 | 249.7 |
| 2 Workers, incluido el renderizado | 157.4 | 470.4 | 337.6 |

Al aumentar de 1 a 2 los Workers utilizados para el renderizado, el tiempo necesario para 6 imágenes disminuyó, pero la memoria máxima en uso aumentó aproximadamente 102 MiB. El proceso incluye el procesamiento del lado del navegador y no incluye la memoria de GPU de otros procesos. Los valores medidos corresponden a un proceso por configuración, no es posible separar el consumo de Worker únicamente.

Luego probamos el desplazamiento en el mapa con las mismas 4 configuraciones, antes de cambiar la colocación de las etiquetas. En las 3 primeras hicimos 3 pruebas normales y 3 con una acción adicional. Con 2 Workers de renderizado hicimos 9 normales y 6 con una acción adicional.

| Distribución | Visualización inicial | Acción adicional | Todas las teselas | Visualización completa | Intervalo máximo | Transmisión y recepción |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| División en el hilo principal | 2,323.9 | 64.6 | 979.2 | 1,279.2 | 60 | 0.0 |
| 1 Worker, solo decodificación | 2,197.3 | 63.5 | 939.0 | 1,199.0 | 60 | 430.1 |
| 1 Worker, incluido el renderizado | 1,882.5 | 50.3 | 738.7 | 1,018.7 | 60 | 100.4 |
| 2 Workers, incluido el renderizado | 1,562.1 | 85.9 | 639.1 | 898.5 | 80 | 121.8 |

Establezca como predeterminados dos Workers para que el mapa se cargue más rápido, los retrasos en las operaciones adicionales se abordarán en la siguiente fase. En la [configuración de la fuente MVT](sources-and-layers.md) puede especificar `workerCount: 1` o `workerCount: 0`. Si el valor es 0 o no se pueden iniciar los Workers, el procesamiento se realizará dividiéndolo en el hilo principal.

### Imágenes y etiquetas utilizadas durante el desplazamiento

Aunque se utilizan dos Workers, en el fotograma inicial de movimiento la selección de teselas tarda 1–2 ms, la disposición de etiquetas 20–33 ms y la preparación de caracteres 5–37 ms. Durante el desplazamiento se limita a los nombres ya visibles y a los nombres de lugares principales y estaciones, recalculando sus posiciones según la vista actual. En la versión final, al registrar detalladamente dos intentos por categoría, la primera disposición se redujo a 1–2 ms y la preparación de caracteres a 1–6 ms. Tras detenerse, se evalúan todos los candidatos antes de notificar `idle`. Este proceso ha tenido ejemplos donde, al finalizar la rotación, la disposición tardó 42 ms y la preparación de caracteres 40 ms, manteniéndose como un factor de interrupción prolongado.

Además, al medir la entrada continua, la mediana entre la entrada de desplazamiento y la visualización fue de 95.7 milisegundos. Dado que un prototipo que retrasa el renderizado detallado de áreas cubiertas por imágenes existentes redujo esto a 57.7 milisegundos, decidimos esperar 80 milisegundos desde la última entrada si hay una imagen en el centro de la tesela recibida durante la operación del puntero. Para permitir que el procesamiento se reanude incluso tras arrastrar durante mucho tiempo, hemos establecido un límite de 300 milisegundos en el tiempo de retraso por vez. No se retrasa el renderizado requerido por otras vistas ni las áreas sin imágenes.

### Diferencias en la visibilidad de los edificios a izquierda y derecha al alejar la vista

En la grabación tras la finalización de la visualización, en el lado izquierdo inferior, cerca de la ciudad de Kiyosu, había edificios, mientras que en el lado derecho inferior, cerca de Yada y Kachigawa, había secciones sin edificios. Proyectando las coordenadas (130, 540) y (670, 540) sobre la superficie terrestre, tomando el origen en la esquina superior izquierda de 800×600 píxeles, la distancia desde la cámara es de aproximadamente 17.95 km para ambas.

En esta fuente de transmisión, la inclusión de los contornos de los edificios comienza desde el nivel de zoom 13. Para la coordenada izquierda se seleccionó `13/7209/3239` y para la derecha `12/3606/1619`. En el lado derecho también había 1,221 contornos en `13/7212/3239`. El número de contornos incluye también agujeros en los edificios, por lo que difiere del número de edificios.

Al determinar el nivel de zoom de las teselas, se incluía la desviación lateral y la profundidad en la dirección de la línea de visión. Aunque la profundidad fuera la misma, se cumplía la condición de que solo un lado cambiara a una imagen más gruesa dependiendo de la relación entre los límites de la tesela y la posición de la cámara.

[Proceso de selección de teselas](../../globe-map/native/raster.c) proyecta la posición de la tesela en un plano vertical alineado con la inclinación de la cámara para calcular la distancia y eliminar la desviación lateral. Se conserva la distancia hacia el horizonte, por lo que en el paisaje lejano se sigue utilizando una imagen más gruesa. Se realizaron [pruebas de regresión](../../globe-map/tests/mvt-viewport.test.ts) en 8 direcciones cambiando la orientación en incrementos de 45 grados. Después de hacer zoom out, los niveles de las zonas delantera izquierda, central y derecha fueron todos nivel 13, y para el paisaje lejano se seleccionaron teselas más gruesas.

La tabla compara los resultados antes (`2caf658`) y después (`dab4c17`) de esta corrección. Los valores de la tercera etapa al principio del informe ya la incluyen.

| Operación | Nuevas teselas de destino (cantidad) | Cantidad recibida (MB) | Todas las teselas | Visualización completa | Intervalo máximo | Acción adicional |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Alejamiento | 27 → 30 | 3.97 → 4.12 | 578.7 → 618.8 | 818.7 → 859.1 | 80 → 80 | 29.1 → 34.0 |
| Desplazamiento | 14 → 14 | 4.31 → 4.31 | 518.7 → 518.7 | 778.7 → 778.7 | 80 → 80 | 48.2 → 30.5 |
| Rotación | 10 → 10 | 4.47 → 4.47 | 578.7 → 598.7 | 798.5 → 819.0 | 100 → 120 | 28.6 → 34.3 |

Al hacer zoom out, las imágenes de destino aumentaron en 3 y la finalización de la visualización se retrasó 40.4 ms. Se priorizó el efecto de mantener los edificios de la calle a la misma distancia frente a la cámara. En pan y rotación, la cantidad de teselas de destino y la cantidad recibida no cambiaron, por lo que no se puede atribuir toda la diferencia entre intentos únicamente a esta corrección.

## Operaciones consecutivas y retorno al punto original

[Programa de medición](../../globe-map/tests/manual/measure-mvt.ts) abierto en Chrome mediante Playwright MCP, se envían 40 entradas con un intervalo de 12 milisegundos. Sin esperar el siguiente renderizado, se avanza 28 veces y luego se retrocede 12 veces. El zoom continuo se realiza con la rueda, el desplazamiento con arrastre y la rotación con arrastre manteniendo presionada la tecla Shift. La interpolación de la vista está desactivada y cada operación se realizó en 3 intentos.

A continuación se muestra el tiempo desde el momento del evento de entrada hasta la recepción de la aplicación, el envío de las órdenes de renderizado y la visualización en el navegador. Cada columna indica la mediana/P95/máximo del evento de entrada recibido. De los 120 envíos realizados, el número de veces que realmente llegaron al navegador se indica como «recibido», y el número de veces que se agruparon en otro renderizado de entrada idéntico se indica como «número agrupado». No hubo ausencias de hora de visualización para las entradas recibidas.

| Operación | Condiciones | Recibido | Número agrupado | Hasta la recepción | Hasta el envío | Hasta la visualización |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Zoom | Antes del cambio | 75 | 19 | 77.6 / 297.7 / 349.5 | 96.6 / 307.9 / 353.5 | 138.2 / 402.3 / 414.2 |
| Zoom | Después del cambio | 113 | 45 | 29.6 / 48.7 / 103.5 | 41.6 / 66.8 / 108.2 | 75.3 / 113.2 / 143.2 |
| Desplazamiento | Antes del cambio | 52 | 6 | 8.1 / 21.7 / 64.1 | 20.8 / 55.8 / 71.3 | 63.2 / 110.2 / 138.3 |
| Desplazamiento | Después del cambio | 87 | 18 | 8.3 / 14.1 / 14.5 | 15.3 / 32.9 / 47.7 | 48.3 / 76.2 / 93.3 |
| Rotación | Antes del cambio | 57 | 11 | 8.2 / 21.2 / 40.0 | 27.0 / 81.1 / 87.0 | 99.3 / 165.3 / 188.2 |
| Rotación | Después del cambio | 85 | 24 | 9.2 / 14.2 / 24.6 | 17.1 / 47.7 / 71.5 | 84.3 / 137.2 / 149.2 |

En la operación de rueda, el número de entradas que el navegador agrupa difiere incluso para la misma secuencia de instrucciones. Justo antes de volver al punto original tras una operación de zoom, el número de nuevas teselas era 16 antes del cambio y 24 después del cambio. Los resultados cuando se fija el destino de desplazamiento se muestran en "Resultados por operación".

Antes de corregir la visualización de edificios a izquierda y derecha, al medir nuevamente el estado anterior, la mediana hasta la visualización fue de 196.2 milisegundos para zoom, 56.3 milisegundos para desplazamiento y 88.2 milisegundos para rotación. El P95 del desplazamiento fue de 113.2 milisegundos en la remedición y de 76.2 milisegundos en la versión final. Al haber pocas muestras de prueba, existen diferencias influenciadas por las condiciones de ejecución, como la mediana de la rotación.

Después de la operación, regresé al punto original y cambié la orientación solo 0.05 grados. Con esta pequeña rotación, el número de solicitudes de nuevas teselas fue 0 en todos los casos. A continuación se presentan las medianas desde cada instrucción hasta la visualización.

| Operación anterior | Regresar al punto original (antes → después) | Pequeña rotación (antes → después) |
| --- | ---: | ---: |
| Zoom | 136.5 → 117.5 | 80.1 → 90.4 |
| Desplazamiento | 113.2 → 106.9 | 81.1 → 88.9 |
| Rotación | 97.1 → 98.7 | 73.4 → 69.9 |

Con una pequeña rotación que utiliza solo el caché, hubo un retraso de aproximadamente 8 a 10 milisegundos después del zoom y después del desplazamiento. Estas pruebas no requieren renderizado de nuevas teselas, por lo que no se espera una reducción del tiempo de procesamiento mediante Worker.

## Verificación de calidad de imagen y funcionamiento

Además de las mediciones de tiempo, hemos creado un vídeo de las tres operaciones habituales. Se establece un color destacado en la superficie antes de la carga, y se detectan los fotogramas en los que la superficie se revela durante el desplazamiento y el fotograma en el que el punto de inicio aparece nuevamente en toda la pantalla. Anteriormente, la superficie podía verse mediante zoom out y rotación. Después de mostrar el primer mapa, el área nueva que entra en pantalla se cubre inmediatamente con una imagen local, y se mantiene el desvanecimiento para el cambio a imágenes detalladas.

Después de la corrección, se verificaron los estados intermedios con 10 fotogramas al hacer zoom out, 9 al hacer desplazamiento y 7 al rotar, sin detectar exposición de la superficie ni reaparición de la pantalla de inicio. Al hacer un desplazamiento grande, en las secciones donde solo hay imágenes de baja resolución, el mapa parece temporalmente casi monocromático, y los detalles de las carreteras y los nombres aparecen después. La última imagen se redujo a 80×60 píxeles, y la diferencia absoluta promedio de cada componente RGB comparada con la grabación anterior fue, en el rango de 0 a 255, 3.00, 0.72 y 0.71 respectivamente. Con el zoom out, se confirmó visualmente que también aparecen edificios en el lado derecho. La grabación también está afectada por la compresión.

Se operaron `examples/osm` y `examples/many-icons` con Playwright MCP, verificando el cambio de mapas, el zoom, el movimiento y seguimiento de iconos. Se están probando los resultados de renderizado con o sin Worker, la selección de nombres de carreteras y edificios, la interrupción del procesamiento, la inversión del orden de finalización, errores al inicio y durante la ejecución, así como el compartimiento y liberación en múltiples vistas.

Se ejecutaron `npm run check` y `npm test -- --reporter=verbose`, que incluye la construcción y el análisis estático de C. En la ejecución final, 4,351 pruebas aprobaron, 5 se saltaron y 0 fallaron. Las pruebas saltadas fueron la reproducción de grabaciones externas, tres relacionadas con la superposición de ráster y la comparación de rendimiento del terreno. En la prueba de instalar el paquete distribuido en otra aplicación, no se pudo obtener el resultado de inicialización del mapa en la primera ejecución completa. Las ejecuciones individuales y la última ejecución completa tuvieron éxito, y la causa de la primera falla no se pudo identificar.

## Reproducción

Prepara un árbol de trabajo compilado y ejecútalo en la raíz del repositorio. Las mediciones normales son de 300 milisegundos para el desvanecimiento y de 180 milisegundos para la interpolación de la vista. Cambia el `globe-map` final al directorio de paquetes del paquete objetivo según la implementación a comparar y separa la salida con `MVT_RUN`. Los resultados se guardarán en `artifacts/mvt-perf/`.

```sh
export MVT_SERVER_URL=http://baseserver2.kekyo.work:8081/osm
driver=globe-map/tests/manual/measure-mvt.ts

MVT_TRIALS=9 MVT_RUN=move node "$driver" transition city globe-map 300 180
MVT_TRIALS=6 MVT_FOLLOWUP=1 MVT_RUN=follow node "$driver" transition city globe-map 300 0
MVT_TRIALS=3 MVT_GESTURES=1 MVT_RUN=inputs node "$driver" transition city globe-map 300 0
MVT_TRIALS=1 MVT_VIDEO=1 MVT_RUN=video node "$driver" transition city globe-map 300 180

MVT_RECORD=1 MVT_TRIALS=10 MVT_RUN=tiles node "$driver" tile city globe-map
for count in 0 decode 1 2
do
  MVT_WORKERS=$count MVT_TRIALS=10 MVT_RUN=tile-$count node "$driver" tile city globe-map
  MVT_WORKERS=$count MVT_TRIALS=3 MVT_RUN=map-$count node "$driver" transition city globe-map 300 180
  MVT_WORKERS=$count MVT_TRIALS=3 MVT_FOLLOWUP=1 MVT_RUN=extra-$count node "$driver" transition city globe-map 300 0
done
```

`MVT_RECORD=1` obtiene una vez las teselas que no están disponibles localmente. `MVT_WORKERS=decode` está destinado exclusivamente a mediciones. Si desea registrar por separado los detalles del procesamiento, añada `MVT_DISPLAY_TRACE=1`. En los desplazamientos normales, se pueden examinar la distribución del tiempo dentro del fotograma y el número de llamadas por capa en las seis mediciones sin especificar Worker.
