# Aforo con límites por fecha

## Uso

En Aforo, selecciona una facility que tenga un covenant financiero de aforo. En Términos del aforo → Límites de aforo por fecha, pulsa Agregar vigencia, captura Desde, Hasta (opcional) y el aforo requerido, y guarda las vigencias. Los extremos son inclusivos. Ejemplo: 1.20x del 15 de marzo al 14 de junio y 1.40x a partir del 15 de junio. Las fechas de ejemplo no se asignaron a ningún cliente real.

Las fechas se guardan en las reglas del mismo covenant de la facility, no en otra lista de límites. Indicadores Financieros conserva y permite editar estas reglas con precisión diaria; las vigencias mensuales anteriores siguen incluyendo todo el mes. No se permiten traslapes, fechas inexistentes ni aforos no positivos. Se admite 1.3, 1.3x o 130%.

## Evaluación y cambios de resultados

- La vista previa, los cortes guardados, el gráfico, la tabla y Excel usan el límite correspondiente a la fecha del corte.
- Editar una vigencia cambia el requerido y el cumplimiento de los cortes incluidos; no cambia su deuda, cartera, selección ni elegibilidad guardadas. Fuera del rango se conserva el límite base guardado con el corte.
- Quitar una vigencia restituye ese límite base. Las reglas existentes de meses excluidos o de no aplicación no generan cumplimiento.
- Guardar las vigencias sincroniza los estados del reporte mensual para esa facility sin eliminar los registros de otras facilities. Si la sincronización falla después de guardar el covenant, se informa el guardado parcial y se permite reintentar.
- Los nuevos cortes toman el límite base del covenant financiero; se evita mantener un límite independiente que contradiga el registrado en Transacciones. Guardar un límite base en Aforo también actualiza ese covenant. Los cortes con términos guardados conservan su base original.
- Las líneas cerradas siguen sin monitoreo y conservan sus cifras históricas.

No se cambiaron importación de loan tapes, clasificación de cartera, fórmulas financieras ni datos de producción. Las diferencias esperadas son el colateral requerido y el cumplimiento en fechas con una vigencia explícita; el cociente colateral/deuda se conserva.

## Archivos

- src/lib/covenantPeriodRules.ts: fechas exactas compatibles con reglas mensuales.
- src/components/covenants/CovenantPeriodRulesEditor.tsx: conserva y edita las fechas diarias.
- src/lib/aforoPeriodRules.ts: validación del aforo y evaluación por fecha.
- src/components/aforo/AforoPeriodRulesEditor.tsx: editor de límites por fecha.
- src/components/aforo/AforoPanel.tsx: integración de reglas, vista previa, historia y sincronización mensual.
- src/lib/aforo.ts: estado No aplica en cálculo y exportación.
- tests/aforoPeriodRules.test.ts: extremos, traslapes, fechas inválidas, compatibilidad mensual, snapshots, cierre, fuentes faltantes, operadores y aislamiento de facilities.
- Este informe.

## Pruebas de interfaz

Prueba local con datos ficticios y db simulado: aforo 1.25x, cuatro cortes antes, dentro y después del rango 15-mar a 14-jun. Al guardar 1.20x, sólo los cortes de los extremos incluidos pasan a Cumple; los exteriores conservan 1.30x. Un rango adicional que empieza el 14-jun es rechazado por traslape. Al empezar el 15-jun y exigir 1.40x se guarda correctamente y cambia el requerido de ese corte, manteniendo deuda $100 y colateral $125. El reporte mensual se actualiza. No se escribieron ejemplos en producción.

## Validación final

- npm run lint: cero errores.
- npm test: 386 pruebas aprobadas, cero fallos (cinco nuevas).
- npm run build: aprobado (21.01 s).
- Pruebas de interfaz con datos ficticios: rangos inclusivos, rechazo de traslapes, rangos consecutivos, normalización 120% → 1.20x, conservación de deuda y colateral, requerido histórico y sincronización del reporte mensual.
- Evidencia de la prueba local: /Users/syscap/Documents/FinMonitor Analisis/2026-10-30/aforo-vigencias-ejemplo.png.

## Publicación

Despliegue dpl_6B2Mf5yjwFic9WsF5YtpZ9gzX93P confirmado Ready y asociado al dominio https://finmonitor-base.vercel.app/. Versión: https://finmonitor-base-23lw081sh-rbarron-9764s-projects.vercel.app/.

La prueba de captura y recálculo se hizo con el panel real y almacenamiento simulado en local. No se asignaron límites de ejemplo ni se guardaron cortes ficticios en clientes de producción. Se cerró la pestaña de prueba y se detuvo su servidor.

## Ajuste: mínimo/máximo y holgura por fecha

El usuario precisó que quiere cambiar la exigencia (mínimo o máximo) por fecha, como en otros covenants, y ver la holgura concreta. Cada vigencia ahora ofrece ≥, >, ≤, < y seguimiento sin límite.

La holgura de aforo es real menos mínimo para condiciones inferiores, o máximo menos real para condiciones superiores. También se muestra su equivalente monetario respecto al colateral límite. Positiva indica margen disponible; negativa indica que el valor está fuera del límite. Con operadores estrictos puede haber holgura cero y aun así incumplimiento, porque la igualdad no está permitida. Sin fuentes o sin límite se muestra N/D, no una holgura inventada.

El aforo calculado colateral/deuda no cambia. Para límites máximos se corrige el sentido del cumplimiento y de la holgura, y se omite la barra de cobertura diseñada para mínimos. Los cortes antiguos que sólo guardaron un mínimo conservan ese comportamiento. Los nuevos cortes conservan también el operador base.

Se actualizan vista previa, tarjeta de holgura, límite y holgura del histórico, y columnas de condición y holgura en el resumen e histórico de Excel. Las reglas se guardan en el mismo covenant y siguen sincronizando el reporte mensual.

Archivos de este ajuste: src/lib/aforo.ts, src/lib/aforoPeriodRules.ts, src/components/aforo/AforoPanel.tsx, src/components/aforo/AforoPeriodRulesEditor.tsx, tests/aforoPeriodRules.test.ts y este informe.

Validación final del ajuste: lint sin errores (también dentro de npm test); 390 pruebas aprobadas, cero fallos; build aprobado (21.44 s); diff sin errores de espacios. Las cuatro pruebas adicionales cubren mínimos frente a máximos en fechas consecutivas, signos de holgura, igualdad y operadores estrictos, fuentes faltantes, conservación del operador y exportación del histórico.

Prueba de interfaz local con datos ficticios: un corte con aforo real 1.25x y mínimo 1.40x presenta holgura -0.15x e incumplimiento. Al guardar máximo ≤1.40x para la misma vigencia, presenta holgura +0.15x ($15 con deuda $100), cumple y sincroniza el reporte. No se modificaron clientes de producción. Evidencia: /Users/syscap/Documents/FinMonitor Analisis/2026-10-30/aforo-holgura-ejemplo.png.

Publicación del ajuste de holgura: dpl_EE2UeqsfA12fW9WuiqH4gwrgYqps, Ready, alias https://finmonitor-base.vercel.app/. Versión https://finmonitor-base-pk7542kjq-rbarron-9764s-projects.vercel.app/. Se cerró la prueba local y se detuvo su servidor. La validación funcional con captura de límites y sincronización se realizó con datos ficticios; no se asignaron condiciones nuevas a facilities reales.
