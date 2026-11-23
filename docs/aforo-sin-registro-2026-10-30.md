# Aforo sin registro no genera alertas

## Corrección

El reporte rellenaba los meses sin captura con status warning y la línea de vida convertía esos registros en «Aforo en alerta». El resumen de crédito también marcaba alerta al no poder calcular cobertura y usaba la cartera global como sustituto del colateral de la facility.

Ahora:

- Sin covenant de aforo de esa facility, el resumen no agrega una comprobación de aforo en alerta; muestra No registrado.
- Un covenant registrado sin medición muestra Sin dato, sin cumplimiento ni alerta inventados.
- El resumen usa observaciones capturadas para esa facility; no calcula un supuesto aforo con toda la cartera y la deuda global del cliente.
- Un cliente sin límite ni mediciones no recibe un bloque de Aforo generado por la plantilla del reporte. Las celdas vacías son grises y Sin dato/No registrado; no llevan semáforo amarillo.
- Agregar un periodo de reporte no crea un registro de aforo vacío cuando no existe condición registrada.
- La línea de vida omite registros sin medición. Conserva las alertas e incumplimientos de observaciones realmente capturadas.
- Los resultados guardados como pausados, no aplicables o sin evaluación incluyen un marcador para que su valor observado no se convierta en una falsa alerta. El valor y el historial se conservan.
- La relación de cartera vigente a pasivos permanece como dato informativo. No se presenta como aforo contractual ni se le asigna un umbral de alerta inventado.

No se borraron datos de producción ni se inventaron límites. Las diferencias de resultados esperadas son la desaparición de alertas de aforo basadas en ausencia de registro y de evaluaciones hechas con deuda/cartera globales. Las mediciones reales y el cero válido se conservan.

## Archivos

- src/lib/aforoMonitoring.ts
- src/lib/aforo.ts
- src/lib/lifecycleTimeline.ts
- src/lib/assetLiabilityAnalysis.ts
- src/db/index.ts (marcador opcional de evaluación en el JSON existente; sin migración)
- src/components/monitoring/CreditUnderwritingPanel.tsx
- src/components/report/ReportView.tsx
- tests/aforoMonitoring.test.ts
- Este informe.

Este despliegue conserva también las validaciones inmediatas, niveles opcionales y mejoras de carga descritas en docs/aforo-validacion-rendimiento-2026-10-30.md, y la paleta compartida de docs/aforo-colores-2026-10-30.md.

## Validación final

- npm run lint: sin errores, incluido también en la suite final.
- npm test: 395 pruebas aprobadas, cero fallos.
- npm run build: aprobado (17.02 s).
- diff sin errores de espacios.
- Pruebas nuevas: ausencias, N/D, cero válido, porcentajes/veces, no generación de bloque vacío, aislamiento de facilities, respaldo legacy explícito, timeline sin eventos vacíos y datos observados sin evaluación neutral.

En la revisión final también se detectó una página adicional de Aforo con seis valores mensuales, mínimo 1.25x y criterios de elegibilidad escritos como ejemplos. Se sustituyó por una gráfica de observaciones registradas para la facility, con huecos donde falta medición; esa página no aparece ni se exporta si no tiene observaciones evaluadas. Se retiraron la línea de mínimo y la tabla de criterios inventados. Las reglas y el colateral reales permanecen consultables en Aforo.

Verificación tras retirar las cifras de ejemplo: npm test 395 aprobadas, cero fallos (incluye lint); npm run build aprobado en 25.85 s. No se cambiaron valores de clientes durante estas comprobaciones.
