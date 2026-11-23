# Corrección del análisis vertical del estado de resultados — 28 de octubre de 2026

## Problema y comportamiento final

La pantalla buscaba la primera cuenta cuyo nombre contenía «ingresos» o «ventas». Esto podía seleccionar Otros ingresos, ingresos por intereses o una partida parcial. La exportación tenía rutas adicionales y podía usar el resumen mapped_data o ignorar la base elegida al generar el formato con jerarquía.

Ahora el estado de resultados divide cada cuenta entre Ventas netas / Ventas totales / Ingresos totales reportados del mismo periodo. La detección requiere nombres completos, también en inglés, y no confunde Cost of Sales, Net Interest Income ni otros ingresos con el total de ventas. Se priorizan ventas netas cuando están reportadas. Si no se identifica una base, se muestra N/D y el selector permite elegir una cuenta o concepto explícitamente.

La fila **Base del análisis vertical** muestra el nombre, importe y 100% de cada periodo. Una base ausente o igual a cero no produce porcentaje. Una base manual ausente en un mes no se sustituye silenciosamente por otra.

Ambas rutas de Excel usan la misma resolución. El formato con jerarquía recibe también la configuración de base y conceptos; un concepto con el mismo nombre de una cuenta conserva su cálculo, sin cambiarse por esa cuenta.

## Valores que cambian

Cambian los porcentajes verticales que antes se dividían entre un ingreso parcial, una base equivocada del resumen o una cuenta distinta de la elegida. No se cambian importes reportados, límites, fórmulas de covenants ni cálculos de los indicadores financieros.

Ejemplo comprobado en pantalla, Aviva Holdings Limited:

- Diciembre 2025: Total Revenues = $74,672,747 → 100%.
- Cost of Sales = $24,702,907 → 33.08%.
- Net Interest Income adjusted by Credit Losses = $29,298,736 → 39.24%.
- Junio 2025 no incluye ese total reportado → N/D en el análisis vertical, sin inventar ventas a partir de un ingreso parcial.

## Archivos

- `src/lib/incomeStatementVertical.ts` (nuevo): base y porcentaje como funciones puras, con caché síncrona de valores.
- `src/components/financials/FinancialPanel.tsx`: base explícita por periodo, selector y porcentajes.
- `src/lib/export.ts`: misma base en los formatos de Excel, incluida la selección por concepto.
- `tests/incomeStatementVertical.test.ts` (nuevo): cinco pruebas de ventas frente a partidas parciales, cero, ausencia, periodos y bases por concepto en ambos formatos de Excel.
- Este informe.

La optimización de render y retiro del párrafo solicitado se documentan en `docs/estados-financieros-rendimiento-2026-10-26.md`.

## Verificación

- Lint: aprobado, cero errores.
- Suite completa: 358 pruebas aprobadas, cero fallos.
- Build: aprobado en 1 min 2 s.
- Diff: sin errores de espacios.
- Recorrido de lectura en Aviva sin guardar conceptos, bases ni covenants.

## Publicación y comprobación final

- Producción confirmada en estado Ready: `dpl_2ESyH9BeEe6agqa3t5EZunaKStVW`.
- Alias: https://finmonitor-base.vercel.app
- URL de versión: https://finmonitor-base-mnctnjwj3-rbarron-9764s-projects.vercel.app
- Después de recargar producción se comprobaron nuevamente las filas reales de Aviva: Total Revenues $74,672,747 = 100%, Cost of Sales $24,702,907 = 33.08%; junio permanece N/D.
- Evidencia: `/Users/syscap/Documents/FinMonitor Analisis/2026-10-28/analisis-vertical-produccion.png`.
- Las pruebas cubren la generación de ambas rutas del Excel. El navegador integrado no entregó un evento de descarga al pulsar Excel; no se afirma haber inspeccionado un archivo descargado desde producción.
