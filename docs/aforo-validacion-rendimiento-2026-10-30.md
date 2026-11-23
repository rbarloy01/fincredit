# Validación, niveles y carga de Aforo

## Configuración

Aforo → selecciona facility → Términos del aforo → Límites de aforo por fecha → Agregar vigencia. Cada rango tiene mínimo/máximo, límite de cumplimiento y Límite nivel 2 (opcional). Sin segundo límite se muestra únicamente Incumple. Si hay dos límites, el nivel 2 debe ser menor para mínimos y mayor para máximos; sólo los incumplimientos se numeran.

Los errores de fechas, traslapes, límites no positivos y gravedad invertida aparecen al editar. Guardar queda deshabilitado mientras el rango sea inválido. Los términos base también muestran errores inmediatamente. Los cortes no se guardan con términos o vigencias pendientes, ni mientras falten las fuentes necesarias para evaluar.

Al configurar dos niveles, el corte, el histórico de Aforo y Excel distinguen nivel 1 y nivel 2. Cerrar una línea elimina la numeración vigente y conserva sus valores. No se asignaron segundos niveles a contratos reales ni se alteraron sus límites.

## Rendimiento

Antes, el panel esperaba todos los loan tapes completos antes de mostrar los límites. Ahora carga términos/covenants por separado: pueden consultarse y prepararse mientras llega la cartera. La evaluación y el guardado permanecen bloqueados durante esa carga o si falla; no se presenta un cumplimiento con fuentes incompletas.

La lectura de Aforo obtiene por archivo sólo filas estandarizadas y su corte, omitiendo análisis, estado del editor y tablas originales duplicadas. Los archivos antiguos sin filas estandarizadas conservan la lectura completa individual. Cada consulta se acota al cliente y al archivo, con concurrencia máxima de tres y cancelación al salir.

Los cortes con fuente guardada evitan volver a recorrer todos los tapes. La vista previa, los cruces y el selector conservan sus resultados mientras no cambien sus insumos; editar límites no vuelve a procesar la cartera completa. Esto reduce trabajo y descarga; no se afirma una medición de latencia en clientes reales.

## Archivos

- src/db/index.ts
- src/lib/aforoPeriodRules.ts
- src/lib/aforo.ts
- src/components/aforo/AforoPanel.tsx
- src/components/aforo/AforoPeriodRulesEditor.tsx
- src/components/aforo/AforoCollateralSelector.tsx
- tests/aforoPeriodRules.test.ts
- tests/loanTapeLoading.test.ts
- Este informe.

## Prueba de interfaz local

Con almacenamiento simulado y datos ficticios se mantuvo pendiente la promesa de cartera: aparecieron los límites y el formulario, mientras Guardar vigencias quedó bloqueado y no se mostraron evaluaciones. Al completar la carga se habilitó la evaluación. Un mínimo de 1.40x con segundo nivel de 1.50x mostró el error inmediatamente y deshabilitó Guardar. Al corregir a 1.30x, un aforo real de 1.25x guardó y mostró Incumple · nivel 2, conservando deuda, colateral y holgura. La suite cubre también un único límite sin numeración, nivel 1, máximos, límites inválidos, lectura reducida por archivo, clientes aislados, corte conservado, cancelación, recuperación legacy y errores visibles.

Evidencia: /Users/syscap/Documents/FinMonitor Analisis/2026-10-30/aforo-niveles-validacion.png.

## Validación final

- npm run lint: cero errores; también aprobado dentro de npm test final.
- npm test: 391 pruebas aprobadas, cero fallos.
- npm run build: aprobado (23.54 s).
- diff sin errores de espacios.

Los resultados que cambian son la numeración de incumplimientos cuando el usuario declara explícitamente un segundo límite. Sin segundo límite, las evaluaciones previas se conservan. La nueva lectura de tapes conserva filas, fechas y clientes; sólo omite datos que Aforo no utiliza. No cambian mapeo de columnas, clasificación de mora, cartera elegible ni deuda.
