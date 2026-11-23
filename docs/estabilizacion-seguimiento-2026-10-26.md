# Seguimiento de estabilización — 26 de octubre de 2026

## Cambios implementados

- **Clientes:** los contadores permanecen en carga hasta completar la consulta. Un error muestra N/D y permite reintentar; nunca se anuncia portafolio estable ni lista vacía por una consulta fallida. Se descartan respuestas de cargas anteriores.
- **Loan tapes en pantalla pequeña:** nombre, corte y calidad conservan su ancho. Las acciones se distribuyen en una fila independiente que puede ocupar varios renglones, sin comprimir el nombre ni ocultar botones.
- **Concordancia Excel/pantalla:** todos los insumos financieros requeridos deben existir para exportar una fórmula calculable. La falta de utilidad, gasto o cuenta deja la medición sin dato. El resumen Excel distingue cumplimiento, alerta, incumplimiento, ausencia, pausa y no aplicabilidad; ya no dice todos cumplen si falta información o la línea está cerrada.
- **Comparativos de cartera:** la misma cobertura mínima de DPD existente rige el valor actual y el anterior. Un mes no evaluable muestra N/D, sin cambio ni tendencia ficticia. Se aplica también a IMOR y DPD ponderado. El puntaje de riesgo no evaluable es null, no cero, tanto en pantalla como en reportes.
- **Reporte descargable de cartera:** la conciliación real detectó que Portada y Evolución usaban otra ruta y todavía mostraban mora anterior cero. Ahora comparten la comprobación de cobertura; los comparativos no evaluables son N/D y se suprimen deltas e insights ficticios. Las gráficas del cockpit conservan huecos en los meses sin DPD. Se añadió una prueba que genera y vuelve a abrir el reporte completo de dos cortes.
- **Base cero real:** el cambio absoluto en puntos porcentuales o pesos y su dirección sí son calculables desde cero. Antes se suprimían; ahora un aumento de mora desde cero se reconoce como deterioro. Sin corte previo no se fabrica una base cero: no hay delta ni tendencia.
- **Resumen por crédito:** no afirma cero créditos deteriorados si no hay identificadores y DPD comparables entre los cortes.
- **Ensayo RLS:** requiere variables QA explícitas, host confirmado y distinto de la base configurada para la app. Se cancela antes de crear fixtures si estas condiciones no se cumplen. No se ejecutó el ensayo destructivo contra producción.

No se modificaron datos de clientes, límites contractuales, clasificación de días de atraso ni migraciones. Los valores válidos se conservan; cambian los falsos ceros, estados y comparativos basados en información ausente.

## Archivos de esta entrega

- `src/components/clients/ClientList.tsx`
- `src/components/loantape/LoanTapePanel.tsx`
- `src/lib/export.ts`
- `src/components/report/ReportView.tsx`
- `src/lib/loanTapeAnalytics.ts`
- `src/components/loantape/LoanTapeCockpit.tsx`
- `src/lib/loanTapeReport.ts`
- `tests/loanTapeReport.test.ts`
- `src/lib/loanTapeRecovery.ts` (reexporta la comprobación común de disponibilidad, sin duplicar reglas)
- `src/services/ai.ts` (tipo del puntaje de riesgo permite null)
- `scripts/verify-authenticated-rls.mjs`
- `tests/reportMissingInputs.test.ts`
- `tests/loanTapeMissingComparatives.test.ts`
- `tests/qaRlsGuard.test.ts`
- Este informe.

## Validación

- Lint: aprobado, cero errores.
- Suite completa: **335 pruebas aprobadas, cero fallos**.
- Build: aprobado, 21.66 s.
- Diff: sin errores de espacios.
- La prueba de Excel genera y vuelve a abrir un libro real, verificando que SIN DATO sobreviva a la escritura; no se limita al objeto previo a exportar.
- La protección QA se prueba en procesos separados con la red bloqueada.
- Lectura anónima en producción: **11 tablas verificadas, cero filas visibles** (`clients`, `profiles`, `organizations`, `documents`, `financial_statements`, `loan_tapes`, `transactions`, `covenants`, `custom_fields`, `crm_contacts`, `crm_activities`). Esto verifica acceso sin sesión, no sustituye el ensayo autenticado entre dos organizaciones.

## Límites de la verificación comercial

No hay un proyecto QA configurado para este ensayo (faltan las variables RLS_QA). Por ello no se declara aprobado el aislamiento autenticado entre organizaciones, la recuperación de altas incompletas ni capacidad multiusuario bajo carga real. Tampoco se reemplaza la aprobación del analista sobre expedientes y reportes completos por las pruebas automatizadas. Estos controles siguen siendo necesarios antes de una venta autónoma a escala.

## Conciliación real del archivo y del reporte descargado

Se descargó el original de Flieben 3 y se sumaron sus columnas Saldo y Días Mora usando la clasificación central. También se descargó desde producción el Excel completo, se volvió a abrir y se verificaron el detalle estandarizado y la portada:

| Dato del corte 2026-10-23 | Original | Pantalla | Excel |
| --- | --- | --- | --- |
| Créditos | 10 | 10 | 10 |
| Saldo | $19,993,124.69 | $19,993,125 (redondeado) | $19,993,124.69 |
| Saldo vencido | $1,905,210.20 | $1,905,210 (redondeado) | $1,905,210.20 |
| Cartera vencida | 9.53% | 9.53% | 9.53% |
| Mora del corte previo sin DPD suficiente | No evaluable | N/D | N/D |
| Cambio de mora contra ese corte | No evaluable | Sin comparativo | Sin comparativo |

La primera descarga reveló un cero residual en la portada y motivó una corrección adicional, su prueba del reporte completo y una segunda descarga. El archivo verificado es `/Users/syscap/Downloads/20261026 - LoanTape_FLIEBEN 3 (1).xlsx` (15 hojas; no genera matriz de migración si los cortes no son comparables). El original no se modificó ni se reimportó.

La comprobación numérica se limita al corte indicado; no certifica todos los expedientes ni todos los cortes históricos. Continúa pendiente la conciliación completa por el analista.

Evidencias:

- `/Users/syscap/Documents/FinMonitor Analisis/2026-10-26/conciliacion-flieben-3.json`
- `/Users/syscap/Documents/FinMonitor Analisis/2026-10-26/loan-tape-controles-adaptados.png`
- `/Users/syscap/Documents/FinMonitor Analisis/2026-10-26/loan-tape-comparativo-sin-dato.png`

Se observó en producción el cambio de los contadores de Clientes: primero Cargando… y después los valores confirmados, sin anunciar estabilidad durante la espera. Las acciones de cada loan tape se comprobaron visualmente en una ventana de 482 px.

### Calidad pendiente en el histórico de Flieben

El corte de diciembre de 2024 conserva 38 registros con estatus PENDIENTE, 9 LIQUIDADA y un registro sin estatus ni identificador utilizable. Por eso el conteo por identificadores de la tabla analítica es 38 y el conteo de filas activas de la cabecera/reporte es 39. Este dato fuente incompleto requiere conciliación antes de afirmar que ambos representan el mismo número de créditos. No se eliminó ni se inventó un identificador para ese registro.

## Publicación final

Versión final Ready en producción, confirmada mediante inspección del alias `https://finmonitor-base.vercel.app`: deployment `dpl_Co5hvBtuT3czku2GrxBapB4GCEX4`, URL `https://finmonitor-base-i7yb826tr-rbarron-9764s-projects.vercel.app`. Se recargó el navegador autenticado después de la publicación. El ajuste final de Reporte conserva N/D cuando el puntaje no es evaluable; no lo convierte en Crítico.
