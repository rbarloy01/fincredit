# Facilities en indicadores y aforo — 26 de octubre de 2026

## Cambios

- `src/components/covenants/FinancialCovenantsPanel.tsx`: reutiliza el calendario mensual general en lugar de construirlo de nuevo para cada evaluación y celda. El filtro y sus acciones caben en ventanas estrechas. Comunica la selección al detalle del cliente.
- `src/components/clients/ClientDetail.tsx`: conserva la facility seleccionada al salir de Indicadores y volver durante la consulta del cliente.
- `src/lib/aforoFacilities.ts`: selección pura de transacciones propias del cliente con covenant financiero cuyo nombre identifica aforo y que tiene un límite numérico positivo con operador, global o en una regla aplicable por vigencia. Un covenant general, sin límite o de otro cliente no habilita una línea.
- `src/components/aforo/AforoPanel.tsx`: lee los covenants mediante `db`, ofrece únicamente las transacciones elegibles y elimina la opción General del cliente. Cuando no hay una transacción elegible explica cómo configurarla y no permite guardar cortes ni términos. No toma el aforo general del cliente como límite de una facility nueva. Los cortes históricos guardados se conservan.
- `tests/aforoFacilities.test.ts`: cubre líneas elegibles, exclusión de pasivos sin transacción, otros clientes, indicadores generales, límites vacíos o inválidos, ausencia de condición, formatos de ratio y reglas por vigencia.

## Alcance

Las líneas de Pasivos Institucionales no son una fuente de facilities para Aforo. Sólo se cruzan transacciones registradas con sus propios covenants financieros. No se crean, copian o cambian covenants ni límites de clientes.

Se comprobó en producción, antes de publicar el ajuste, que Red Girasol tiene dos transacciones en el filtro: 2024HEXACAP/0035 muestra tres indicadores y está terminada; 2025LP/0007 no tiene indicadores asignados. Flieben 3 no tiene transacciones registradas, por lo que su filtro deshabilitado corresponde a sus datos.

No cambian las fórmulas financieras, los valores de indicadores, los umbrales de clasificación de cartera ni el cálculo de los cortes históricos de aforo.

## Verificación

- `npm run lint`: sin errores.
- `npm test`: 305 pruebas aprobadas, cero fallos.
- `npm run build`: aprobado en 22.26 segundos.
- `git diff --check`: sin errores.
- Producción Ready: `dpl_8oThLdrdWokf4YwakMvis9iyT4kp`, alias `https://finmonitor-base.vercel.app/`.
- Verificación autenticada posterior al despliegue: selección de 2024HEXACAP/0035, tres indicadores históricos y estado Terminada; al navegar a Aforo y volver permanece seleccionada la misma facility. En Aforo aparece el estado sin facilities elegibles y no hay controles para capturar aforo, pues las transacciones de Red Girasol no tienen ese covenant con límite. No se modificaron registros de clientes durante esta comprobación.
- Evidencia: `/Users/syscap/Documents/FinMonitor Analisis/2026-10-26/filtro-facility.png`.

## Captura de aforo desde facilities actuales

La restricción anterior no venía acompañada de una opción explícita para dar de alta el covenant de aforo desde una facility. Se agregó:

- `src/components/transactions/TransactionPanel.tsx`: botón Configurar aforo en cada tarjeta; abre esa facility y enfoca la captura.
- `src/components/transactions/FacilityTermsEditor.tsx`: campo Límite de aforo y botón Guardar aforo de esta facility. Crea un covenant financiero vinculado a la transacción. Si ya existe uno, actualiza únicamente su límite y conserva fórmula, notas, reglas por vigencia y condición contractual; si había seguimiento sin condición, habilita un mínimo. Cuando hay varios covenants de aforo exige editar el correspondiente en Indicadores y no los une.
- `src/lib/aforoFacilities.ts`: genera el registro con ratio positivo, acepta 1.3x y 130% como 1.3 veces y rechaza valores ausentes o inválidos. El cálculo identifica explícitamente el colateral y deuda de la facility; no usa activo total ni pasivos como sustitutos.
- `src/components/aforo/AforoPanel.tsx` y `src/components/clients/ClientDetail.tsx`: acceso Configurar aforo en Transacciones desde el estado sin facilities elegibles.
- `src/lib/financialMetrics.ts` y `src/lib/covenantFormat.ts`: etiqueta legible para el cálculo de aforo y unidad en veces. No cambian valores de indicadores; el alta del límite por sí sola no crea medición ni cumplimiento.
- `tests/aforoFacilities.test.ts`: prueba normalización, habilitación de la transacción correcta, formato compartido, validación y ausencia de un valor inventado con datos de EEFF.

El límite debe capturarlo el analista conforme al contrato; no se precarga ningún límite contractual de ejemplo ni se guarda un covenant en datos reales para probar el formulario.

Verificación de esta captura: lint aprobado, 306 pruebas aprobadas sin fallos, build aprobado en 1m 5s y diff sin errores. Los límites existentes y los valores financieros de los clientes no se modificaron.

Producción Ready para la captura: `dpl_5UEELVCCQ2km2ZXgpyKEBM8JH5qj`, alias `https://finmonitor-base.vercel.app/`. Se verificó en sesión autenticada que las dos tarjetas de Red Girasol ofrecen Configurar aforo y que la de 2025LP/0007 abre y enfoca Límite de aforo de esta facility. El campo quedó vacío y Guardar deshabilitado; no se registraron límites ficticios ni se alteraron datos del cliente. Evidencia: `/Users/syscap/Documents/FinMonitor Analisis/2026-10-26/registrar-aforo-facility.png`.
