# Indicadores y conceptos definidos de Aviva — 26 de octubre de 2026

## Diagnóstico comprobado en la app

Son dos expedientes separados. AVIVA (RFC HBR210518BC7) tiene once periodos; Aviva Holdings Limited (sin RFC capturado) tiene dos. No se trasladaron cuentas ni conceptos entre ellos.

En Aviva Holdings Limited sí estaba guardado el concepto Margen Financiero Ajustado, definido con la cuenta Net Interest Income adjusted by Credit Losses. La tabla de conceptos muestra $3,753,487 en junio de 2025 y $29,298,736 en diciembre de 2025. El ratio automático no lo utilizaba y aparecía sin margen ajustado.

## Causas y correcciones

1. `db` guarda los ajustes con caché por cliente, pero el lector de conceptos del motor y la exportación seguían buscando una clave anterior. `src/lib/clientConcepts.ts` lee la clave actual, valida la estructura y nunca usa conceptos de otro cliente.
2. El ratio de margen ajustado buscaba una cuenta extraída, sin conectar la definición propia del analista. `src/lib/financialMetrics.ts` usa el concepto único del mismo cliente con nombre exactamente equivalente a Margen financiero ajustado. Conserva la prioridad de las correcciones explícitas del analista. Si hay varias definiciones equivalentes, una dependencia circular o faltan insumos, devuelve N/D; no elige una fórmula arbitraria ni rellena con cero.
3. Buscar cualquier cuenta que contuviera ajustado podía confundir utilidad ajustada con margen ajustado. Se requiere el concepto específico o un alias ya configurado para él.
4. `src/components/clients/ClientDetail.tsx` carga conceptos y reglas de consolidación antes de mostrar análisis. Evita que Estados Financieros e Indicadores calculen con distinta configuración según qué pestaña se abrió primero.
5. `src/components/financials/FinancialPanel.tsx` espera el guardado del concepto, informa errores y propaga el cambio para recalcular. La tabla de conceptos, las bases verticales y la exportación usan el mismo evaluador estricto.
6. `src/lib/covenantFormat.ts` y FinancialPanel comparten las unidades de ratios con Indicadores. Un margen se muestra como porcentaje, no como decimal sin unidad; un cero reportado conserva su unidad.
7. `src/components/financials/AccountFeedbackPanel.tsx` permite corregir también margen financiero ajustado, utilidad operativa ajustada e ingresos core.

## Bloqueo de Indicadores

El reporte repetía la extracción y consolidación de las mismas métricas para cada fórmula, periodo, resumen y celda. `src/lib/financialCalculation.ts` comparte esos resultados exclusivamente durante un cálculo síncrono. Cada nueva evaluación comienza sin esa caché, por lo que cambios de cuentas, reglas y fuentes no reutilizan valores antiguos. FinancialCovenantsPanel aplica ese contexto a su cálculo y renderizado. También carga las notas por lote mediante el método de db existente, en lugar de esperar una consulta por covenant.

Prueba de rendimiento reproducible con datos sintéticos: 24 estados, seis lecturas del perfil por estado. Antes 999 ms, con el contexto 57 ms (17.4 veces más rápido), con igualdad exacta de todos los valores. Es una medición del cálculo, no una promesa de tiempo de red ni de velocidad total de la página.

## Archivos y pruebas

Además de los archivos anteriores se modificó `src/lib/export.ts` para leer los conceptos del cliente y compartir su evaluación. Las nuevas pruebas están en `tests/financialCalculation.test.ts` y `tests/clientConcepts.test.ts`: aislamiento, liberación tras errores, correcciones posteriores, conservación de anualización y cifras, enlace del concepto propio, cero válido, dependencia circular, duplicidad y formatos.

## Valores que cambian

El margen de Aviva Holdings pasa de no disponible a calculable con su fórmula ya guardada, únicamente en los periodos que tienen sus insumos. No se escribieron importes, cuentas o fórmulas en los registros del cliente. La cuenta original y el concepto definido permanecen intactos. Las correcciones de rendimiento mantienen los resultados; el nuevo formato sólo cambia la representación. Una cuenta ajustada de otro concepto deja de sustituir un margen ajustado ausente.

## Verificación local

- `npm run lint`: sin errores.
- `npm test`: 312 pruebas aprobadas, cero fallos.
- `npm run build`: aprobado en 22.90 s.
- `git diff --check`: sin errores.
- Producción Ready: `dpl_BLH2tWBYwB6Y8TYVjBdXXS6JYqF6`, alias `https://finmonitor-base.vercel.app/`.
- Verificación autenticada posterior al despliegue: Aviva Holdings Limited muestra 39.24% en Estados Financieros y el mismo 39.24% en Indicadores Financieros para diciembre de 2025, usando el concepto ya guardado. El cambio de pestaña y lectura del reporte respondió en 516 ms en esta comprobación; no es una garantía de latencia para todos los clientes o consultas. No se guardaron cambios en datos del cliente.
- Evidencia local: `/Users/syscap/Documents/FinMonitor Analisis/2026-10-26/aviva-margen-corregido.png`.
