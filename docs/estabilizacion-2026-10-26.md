# Estabilización de FinMonitor — 26 de octubre de 2026

## Criterios de aceptación

Esta revisión prioriza consistencia y fallos comprobados. No agrega módulos ni equivale a una certificación comercial o de seguridad.

| Recorrido | Condición exigida | Validación |
| --- | --- | --- |
| Indicadores | Una fuente ausente produce N/D; un cero reportado conserva cero | Pruebas de fórmula, evaluación y mapa de insumos |
| Cuentas | Intereses y comisiones no se confunden; activo y pasivo corriente no se sustituyen entre sí | Pruebas con un solo concepto presente |
| Línea cerrada | Conserva historial sin incumplimientos actuales | Suite existente por transacción, dashboard y exportación |
| Aforo | Sólo transacciones propias con covenant y límite; sin colateral/deuda no se presume cumplimiento | Suite existente de aforo, elegibilidad y selección de colateral |
| Loan tapes | Sin DPD suficiente no aparecen mora ni riesgo cero | Nuevas pruebas de resumen, distribución, tendencias, presentación y bloques guardados |
| Guardado | Un fallo del servidor no se confirma como guardado local ni borra el respaldo anterior | Pruebas de persistencia con respuestas simuladas |
| Usuarios | El alta sólo se anuncia completa si se creó el perfil de la organización autorizada | Pruebas del endpoint con proveedor simulado |
| Navegación | Los reportes conservan ancho útil en ventanas estrechas | Comprobación visual del menú adaptable |

## Fallos corregidos

### Ausencia de datos y cuentas distintas

El evaluador de fórmulas sustituía referencias ausentes por cero salvo en cartera. Eso producía diferencias reales: Estados Financieros mostraba N/D para utilidad ajustada o gastos operativos, pero Indicadores presentaba 0%. Ahora todas las referencias requeridas son necesarias. La falta de una cuenta, métrica o concepto deja la fórmula sin dato. El cero informado sigue siendo cero y puede constituir incumplimiento cuando el límite lo exige.

El lector aproximado de ingresos podía tomar intereses como comisiones o viceversa. Se conserva la identificación mediante reglas y alias configurados, pero el respaldo ya no mezcla esos conceptos por similitud de texto. Tampoco se toma pasivo corriente como activo corriente. Para estos dos últimos totales se priorizan las cuentas identificadas sobre el resumen mapped_data; se mantiene compatibilidad con registros antiguos sin detalle.

El mapa de fórmulas y el editor dejan de describir o dibujar como cero un insumo desconocido.

### Workspace de loan tapes

El resumen y las tendencias aplican la misma disponibilidad de DPD usada por la app, sin cambiar las fronteras de clasificación de portfolioRules. Sin detalle, con saldo no evaluable o cobertura insuficiente, muestran N/D. La distribución se calcula con las filas vigentes y no reutiliza un resumen de mora antiguo. Los bloques guardados se recalculan al cargar conservando identificador, fecha y tipo de presentación. El formateador no vuelve a transformar null en 0% o $0.

### Guardado de configuraciones

setClientSetting escribía la caché antes de persistir y podía terminar sin error aunque fallaran la tabla principal y el respaldo. El respaldo además se borraba antes de insertar su reemplazo. Ahora se actualiza el respaldo existente, se conserva la caché anterior cuando falla el servidor y se informa un error real. La app muestra un aviso de guardado no confirmado incluso para acciones antiguas que lanzan el guardado sin esperarlo. Las lecturas de respaldo hidratan la misma caché por cliente que consume el motor de conceptos.

La lectura también consulta el respaldo cuando la tabla principal responde correctamente pero no tiene esa clave; de otro modo, un guardado realizado por el mecanismo de compatibilidad desaparecía de la pantalla en la siguiente carga. Se prueba ese guardado seguido de lectura.

### Cargas completas

Transacciones carga archivos por lote y reúne contrato, disposiciones, términos y pipeline antes de mostrar la facility. Indicadores muestra un estado de carga hasta recibir covenants y notas. Ambos ofrecen reintento y descartan respuestas anteriores al cambiar de carga. No se presentan contadores cero ni falta de facilities como si fueran resultados antes de terminar la lectura.

### Altas de usuarios

El endpoint comprobaba la creación en Auth pero ignoraba el resultado de profiles. Ahora valida datos básicos, exige organización del manager y no responde éxito si falta el identificador o falla el perfil. Devuelve el identificador y estado pendiente para revisión administrativa. No se elimina ninguna cuenta para revertir el error. Las pruebas no crean usuarios reales.

### Ventanas estrechas

El menú fijo ocupaba 280 px incluso en el navegador integrado de 482 px. En anchos pequeños pasa a un menú desplegable con cierre por botón, fondo o Escape. El contenido conserva su ancho disponible y las tablas usan su desplazamiento interno.

## Qué resultados cambian y por qué

- Indicadores que usaban un insumo ausente pasan de un número aparente a N/D. Esto evita falsos cumplimientos y falsos incumplimientos.
- Ratios de liquidez dejan de dividir una cuenta de pasivo entre sí misma cuando no existe activo corriente identificado.
- Si una lectura previa duplicaba intereses como comisiones, los ingresos core dejan de duplicarse. Los dos conceptos siguen sumándose cuando ambos están identificados.
- Mora o riesgo desconocidos dejan de representarse como cero en el workspace; un cero real con DPD reportado se conserva.
- No se cambian las reglas de clasificación de cartera, las fórmulas contractuales ni límites guardados. No se trasladan datos entre entidades.

## Archivos de esta revisión

- `src/lib/financialMetrics.ts`
- `src/lib/indicatorInsights.ts`
- `src/components/covenants/FinancialCovenantsPanel.tsx`
- `src/components/transactions/TransactionPanel.tsx`
- `src/lib/loanTapeWorkspace.ts`
- `src/components/loantape/LoanTapeWorkspaceBlock.tsx`
- `src/components/loantape/LoanTapePanel.tsx`
- `src/db/index.ts`
- `api/admin/users/create.ts`
- `src/App.tsx`
- `index.css`
- `tests/stabilizationAcceptance.test.ts` (nuevo)
- `tests/clientSettingPersistence.test.ts` (nuevo)
- `tests/adminUserCreation.test.ts` (nuevo)
- `tests/creditRiskModel.test.ts` y `tests/indicatorInsights.test.ts`: actualizan las expectativas anteriores que exigían sustituir ausencia por cero.
- Este informe.

## Validación local

- Lint: aprobado, sin errores de TypeScript.
- Suite: 327 pruebas aprobadas, cero fallos.
- Build: aprobado en 20.41 s.
- Diff: sin errores de espacios.

## Alcance pendiente antes de una venta amplia

- Validar aislamiento RLS con sesiones de dos organizaciones en un entorno de QA separado. No se ejecutó el script existente de RLS porque crea y elimina fixtures y usuarios en el servidor configurado.
- Ensayar recuperación operativa de un alta incompleta en ese entorno, no con cuentas reales.
- Hacer conciliación firmada por el analista de un expediente completo por financiera y sus reportes descargados. Las regresiones y los recorridos de lectura no sustituyen esa aprobación.
- Medir capacidad concurrente con un volumen y número de usuarios acordados; esta revisión no es una prueba de carga.

La base mejora con esta revisión, pero estos controles pendientes impiden declarar una venta autónoma a escala como producto certificado.

## Publicación y comprobación en producción

Publicación final confirmada Ready en Vercel, con alias https://finmonitor-base.vercel.app. Identificador: dpl_2LL3KiFg6KN2pSPCqwPPZDcL4Shx; deployment: https://finmonitor-base-a1evn76l3-rbarron-9764s-projects.vercel.app.

Se recargó la app con la sesión existente y se realizaron recorridos de lectura, sin cambiar límites, estados contractuales ni reimportar archivos:

- **Aviva Holdings Limited (sin RFC; entidad distinta de AVIVA):** margen financiero de diciembre de 2025 permanece en 39.24%. Rentabilidad operativa, eficiencia operativa, razón corriente, cobertura de deuda y liquidez inmediata muestran N/D cuando no tienen insumos. Se observó el mensaje de carga antes del reporte.
- **Red Girasol (RGI160414TR9):** Transacciones mostró primero la carga y después las dos facilities con sus metadatos. 2024HEXACAP/0035 aparece terminada y sin monitoreo actual. Su filtro conserva siete cortes mensuales, incumplimientos históricos y tres deterioros; enero de 2025 no presume cartera vencida cero: muestra N/D. Noviembre también muestra N/D. 2025LP/0007 muestra que aún no tiene indicadores asignados, sin heredar los límites de la anterior. Conserva la etiqueta de incumplimiento técnico registrada por el analista, separada de la evaluación financiera automática.
- **FLIEBEN 3 (FTR2206222Z4):** tres loan tapes cargados. El corte del 23 de octubre de 2026 muestra diez créditos, saldo redondeado de $19,993,125 y cartera vencida de 9.53%, con riesgo Alerta. Los dos archivos antiguos muestran Riesgo no evaluable. Se conservan los avisos sobre discrepancias entre estatus y DPD.
- **Navegación en 482 px:** abre el menú, permite ir a Clientes y se cierra al navegar; el contenido recupera el ancho disponible.

Evidencia local:

- `/Users/syscap/Documents/FinMonitor Analisis/2026-10-26/estabilizacion-red-girasol.png`
- `/Users/syscap/Documents/FinMonitor Analisis/2026-10-26/estabilizacion-flieben-3.png`

### Hallazgos restantes del recorrido

La adaptación del menú no completa el diseño de todos los componentes: la cabecera de archivos de loan tapes aún distribuye mal algunos controles en ancho pequeño. Además, la lista general de Clientes aún presenta contadores provisionales cero mientras termina de cargar sus datos. Estos hallazgos no se incluyen como corregidos en esta entrega. La validación productiva fue de lectura; los fallos de guardado y de alta de usuarios se validaron mediante pruebas simuladas, sin provocar fallos ni crear cuentas reales en producción.
