# Flieben 3 — recuperación del loan tape del 23 de octubre de 2026

## Qué ocurrió

La pantalla mostraba diez registros por saldo cero, sin clientes ni DPD y con riesgo Bueno. El archivo original privado sí contiene diez registros con saldo, cliente, tasa, fechas y días de mora.

Había dos errores que se combinaban:

- El detector de resúmenes se ejecutaba antes que el detector genérico de detalle. Una columna Producto dentro de un loan tape podía hacer que se descartaran el resto de sus campos.
- El lector numérico convertía una moneda sin importe, como MXN, en cero después de quitar el texto de moneda. Así, Moneda podía parecer una columna numérica de saldos al detector de resúmenes.

La lectura de resumen no guardaba las columnas de origen para corregir el mapeo. Se agregó acceso al original privado y una relectura con vista previa, sin crear otro loan tape ni pedir una nueva carga del archivo.

## Resultado contrastado directamente con el Excel original

| Dato | Lectura anterior | Lectura de detalle corregida |
| --- | ---: | ---: |
| Registros | 10 rubros de resumen | 10 registros de cartera |
| Clientes identificados | 0 | 10 |
| Saldo | $0 | $19,993,124.69 |
| Monto original | Sin dato | $27,400,000.00 |
| Cartera vigente, conforme a portfolioRules | No calculable | $18,087,914.49 |
| Cartera atrasada | No calculable | $0.00 |
| Cartera vencida | No calculable | $1,905,210.20 (9.5293%) |
| Tasa ponderada por saldo | Sin dato | 27.3865% |

La cantidad de registros no estaba mal: lo incorrecto era interpretarlos como un resumen y perder sus campos y saldos.

## Avisos que se conservan

- Una fecha de inicio es posterior al corte del archivo. Se mantiene el valor original y se advierte; no se ajusta una fecha sin evidencia.
- Cuatro filas etiquetadas CORRIENTE tienen días de atraso positivos. Un estatus genérico depende de la definición del emisor: provoca advertencia y no sustituye el DPD reportado. Los buckets explícitos de días y Al corriente continúan siendo evidencia fuerte.
- La columna Crédito coincide con el monto original y sólo contiene siete valores distintos para diez registros. No se fuerza como identificador único; se conserva la inferencia de identidad que ya usa la app, señalada como inferida.
- Los cortes históricos de 2023 y 2024 no se sobrescriben con este archivo ni se presume continuidad mensual entre cortes separados.

## Cambios

- `src/lib/loanTapeImport.ts`: preferir el detalle identificado sobre un resumen; no sumar dos veces detalle y resumen. Si sus totales difieren, advertir la diferencia conservando el resumen como contexto.
- `src/lib/numberParsing.ts`: una moneda o símbolo sin cifra devuelve falta de dato en el lector nullable. Se conservan los ceros reportados, los formatos numéricos y la lectura previa del guion contable.
- `src/lib/portfolioRules.ts` y `src/lib/loanTapeAnalytics.ts`: distinguir estatus genérico CORRIENTE de un bucket explícito de cero días para validación; no cambiar las fronteras de clasificación ni los DPD reportados.
- `src/lib/loanTapeRecovery.ts`: releer Excel/CSV con el mismo importador, conservar versiones anteriores completas y permitir restaurarlas; comprobar disponibilidad de DPD antes de presentar un riesgo evaluable.
- `src/db/index.ts`: descargar el original mediante la URL privada existente y rechazar respuestas fallidas.
- `src/components/loantape/LoanTapePanel.tsx`: Descargar original, Releer original, vista previa, guardado con respaldo y restauración. Sin detalle o cobertura suficiente de DPD, mostrar Riesgo no evaluable en vez de Bueno.
- `tests/sourceDocumentDownload.test.ts`, `tests/loanTapeDetailPriority.test.ts`, `tests/loanTapeCurrencyAmounts.test.ts` y `tests/loanTapeRecovery.test.ts`: regresiones, conservación de datos y recuperación.
- Este documento es nuevo.

## Alcance de los valores que cambian

Los archivos que habían sido confundidos con resúmenes recuperan sus columnas de detalle. Los libros con detalle y resumen de la misma cartera dejan de duplicar saldos. Los textos de moneda sin importe dejan de convertirse en cero. Una etiqueta genérica de estatus no puede cambiar los días numéricos del archivo. No se cambiaron las reglas de cartera de portfolioRules, las fórmulas financieras ni datos del Excel original.

## Validación y producción

- `npm run lint`: aprobado, sin errores.
- `npm test`: 302 pruebas aprobadas, cero fallos.
- `npm run build`: aprobado (19.09 s).
- `git diff --check`: sin errores.
- Despliegue de producción confirmado Ready: `dpl_41GRd8XH2A52vULMjuLV2UkwdUJm`, alias `https://finmonitor-base.vercel.app/`.
- Se ejecutó Releer original en la sesión autenticada de FLIEBEN 3 y se contrastó la vista previa con el Excel: diez registros, saldo de $19,993,124.69. Se guardó la lectura corregida sobre el mismo loan tape.
- La pantalla posterior al guardado confirma diez créditos vivos y diez clientes, saldo de $19,993,125 redondeado, cartera vigente de 90.47%, vencida de 9.53% y riesgo Alerta. Se conserva el original y aparece Restaurar lectura anterior. Continúan tres archivos, sin duplicar la carga ni sobrescribir los cortes históricos.
- El editor vuelve a mostrar las columnas originales y sus ejemplos, incluidos cliente, saldo y días de mora.
- Evidencia visual local: `/Users/syscap/Documents/FinMonitor Analisis/2026-10-26/flieben-3-corregido.png`. La ventana integrada tiene un ancho reducido; la comprobación de cifras se realizó también en el texto visible de la pantalla.
