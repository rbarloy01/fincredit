# Red Girasol: análisis vertical y capital contable — 28 de octubre de 2026

## Hallazgos comprobados en producción

El estado de resultados tiene Comisiones cobradas e Ingresos por intereses, con subtotales de Resultado por servicios y Margen financiero; no tiene una línea llamada Ventas/Ingresos totales. La resolución anterior exigía un total explícito y dejaba todos los porcentajes verticales en N/D. La nueva base financiera suma intereses y comisiones cobradas sólo si ambos están reportados y el estado tiene estructura financiera. Los totales de ventas reportados y las selecciones manuales conservan prioridad. No se añaden gastos, resultados ni márgenes a los ingresos.

Los importes de capital visibles en la app se contrastaron contra sus componentes en los ocho cortes de 2026, sin duplicar Capital contribuido ni Resultados acumulados/Capital ganado. Esta comprobación es sobre los registros actuales, no sobre los PDF originales: la pantalla muestra los nombres de los archivos pero no ofrece acceso a sus originales y no se descargaron. No se sustituyó ningún importe almacenado ni se afirma que la extracción coincida con el PDF.

| Corte | Capital reportado | Suma de componentes | Reportado menos suma |
|---|---:|---:|---:|
| 31 DE ENERO DE 2026 | $17,814,000 | $17,814,000 | $0 |
| 28 DE FEBRERO DE 2026 | $16,894,000 | $16,895,000 | $-1,000 |
| 31 DE MARZO DE 2026 | $16,813,000 | $16,813,000 | $0 |
| 30 DE ABRIL DE 2026 | $15,788,000 | $15,789,000 | $-1,000 |
| 31 DE MAYO DE 2026 | $16,363,000 | $16,364,000 | $-1,000 |
| 30 DE JUNIO DE 2026 | $15,086,000 | $15,087,000 | $-1,000 |
| 31 DE JULIO DE 2026 | $13,791,000 | $13,792,000 | $-1,000 |
| 31 DE AGOSTO DE 2026 | $12,900,000 | $12,901,000 | $-1,000 |

La etiqueta COINCIDE aparecía incluso con diferencias de $1,000 porque el cuadre acepta tolerancias para documentos en miles. Ahora se presenta Dentro de tolerancia si existe diferencia, sin afirmar igualdad ni atribuir con certeza su causa a redondeo. Se conserva el total reportado, sin forzarlo a la suma.

## Protección adicional de los cálculos

Se encontró que getMetric(equity) daba prioridad a mapped_data sobre las cuentas. Ahora un total de capital explícito del balance alimenta los indicadores y covenants antes del resumen. El cero y el capital negativo son valores válidos; totales contradictorios generan N/D. El resumen de capital sólo queda como compatibilidad para registros sin detalle. Las correcciones explícitas del analista conservan su prioridad.

Esta corrección cambia resultados cuando el resumen discrepaba del total reportado; los valores de capital de Red Girasol comprobados en pantalla ya eran los del total reportado y se conservan. No modifica límites ni datos de producción. Las columnas de cuenta/base del análisis vertical permanecen visibles al desplazarse horizontalmente.

## Archivos de esta corrección

- src/lib/incomeStatementVertical.ts
- src/lib/reportedEquity.ts (nuevo)
- src/lib/financialMetrics.ts
- src/components/financials/FinancialPanel.tsx
- src/components/audit/AuditPanel.tsx
- tests/incomeStatementVertical.test.ts
- tests/reportedEquity.test.ts (nuevo)
- Este informe.

## Verificación

- Lint: cero errores.
- Pruebas: 363 aprobadas, cero fallos.
- Compilación local final: aprobada en 18.30 s.
- Comprobación adicional con las cuentas visibles de los 26 cortes de Red Girasol: la base financiera coincide con intereses + comisiones cobradas y el cálculo de capital usa el total reportado incluso ante un resumen deliberadamente distinto. Agosto de 2026: base de ingresos $16,754,000; capital reportado $12,900,000.
- Diff: sin errores de espacios.

La revisión visual encontró que el fondo translúcido del tema dejaba pasar texto bajo la columna fija de la base. Se reemplazó por un fondo opaco que sigue el esquema claro/oscuro, manteniendo los nombres legibles al desplazar los 26 cortes.

## Publicación comprobada

- Producción Ready: `dpl_6PDiEji77uHT9VcTXmE8Wuk2X3Qp`. Alias https://finmonitor-base.vercel.app
- Versión: https://finmonitor-base-k75uwt0ju-rbarron-9764s-projects.vercel.app
- Recarga y revisión real de Red Girasol: base de agosto $16,754,000 y fondo opaco en la columna fija confirmados. La conciliación muestra capital extraído $12,900,000, suma $12,901,000, diferencia -$1,000 con estado Dentro de tolerancia.
- Evidencias: `/Users/syscap/Documents/FinMonitor Analisis/2026-10-28/red-girasol-capital-produccion.png` y `/Users/syscap/Documents/FinMonitor Analisis/2026-10-28/red-girasol-vertical-produccion.png`.
- Pendiente de evidencia externa: contrastar los importes extraídos con un PDF original de 2026; la revisión de registros no prueba exactitud de extracción.
