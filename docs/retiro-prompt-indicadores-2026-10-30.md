# Retiro del prompt visible en indicadores financieros

Se retiraron la caja «Prompt AI para insights», el botón «Copiar prompt AI» y su estado, controlador de portapapeles y generación de texto dentro de FinancialCovenantsPanel.tsx.

El texto era una salida para copiar manualmente. No alimentaba los cálculos, las fórmulas, los límites, la evaluación de covenants ni la detección de mejoras y deterioros. Se mantienen el insight para el analista, los favoritos y el reporte de desempeño. También se mantiene el editor de fórmulas; es una función independiente del bloque retirado.

Archivos modificados: src/components/covenants/FinancialCovenantsPanel.tsx y este informe. No se modificaron datos de clientes ni funciones de cálculo.

Validación: npm run lint sin errores; npm test 381 pruebas aprobadas, cero fallos; npm run build aprobado (37.41 s); diff sin errores de espacios.

Producción: dpl_3b2iAscjaSypZsrTQFcX87x7rMta, confirmado Ready y asociado a https://finmonitor-base.vercel.app/. Se recargó Red Girasol y se verificaron cero cajas «Prompt AI para insights» y cero botones «Copiar prompt AI». Los conteos del reporte permanecieron en 36 indicadores, 5 calculados, 3 deterioros, 1 mejora y 31 sin datos para todas las facilities. También se abrió 2024HEXACAP/0035: conserva tres indicadores históricos y el final de la tabla pasa directamente a sugeridos, sin la caja del prompt.

Evidencia: /Users/syscap/Documents/FinMonitor Analisis/2026-10-30/indicadores-sin-prompt.png.
