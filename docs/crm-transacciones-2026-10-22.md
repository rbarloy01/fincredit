# Conexión de CRM con Transacciones

## Problema corregido

Las líneas de monitoreo de CRM vivían en `master_org_pipeline`, mientras que Transacciones usaba contratos, disposiciones y ajustes por ID. La tabla global de CRM repetía el saldo del cliente en sus contratos. Cambiar una transacción no actualizaba esos valores independientes.

## Comportamiento nuevo

- Cada transacción aparece automáticamente en el monitoreo de CRM por su ID, con nombre, monto, moneda, saldo, utilización, etapa, estado confirmado por el analista y responsable.
- CRM consulta los datos actuales al abrirse; no depende de que alguien copie sus valores o pulse Guardar pipeline para sincronizar Transacciones.
- El botón Ver / editar transacción abre esa facility expandida. Administrar transacciones permite ir a la fuente de estos datos.
- La tabla general de CRM muestra el saldo individual y la etapa/estado de cada transacción. No sustituye un monto cero por el monto del cliente y no supone disposición total cuando falta saldo.
- Las tarjetas del pipeline comercial muestran también las líneas de cada cliente. La etapa comercial del cliente sigue siendo distinta de la etapa de cada facility: cerrar una línea no cierra las demás.
- El resumen Monitoring del dashboard usa estas mismas líneas y excluye las terminadas, dormant y huérfanas. Una línea cerrada conserva sus cifras como antecedente, con Sin monitoreo.
- Las capturas manuales anteriores se conservan. No se enlazan automáticamente por nombre, ni se suman otra vez cuando el cliente ya tiene transacciones. El analista puede seleccionar una transacción para vincular una captura y guardar el pipeline; la captura original y sus movimientos quedan en Antecedentes de CRM. Se puede deshacer ese vínculo restaurando la captura.
- Si una transacción desaparece, su captura vinculada queda como antecedente no activo; no se asigna a otra transacción con el mismo nombre.

## Reglas comunes de saldo y estado

1. Cuando existen disposiciones con importes completos, manda el saldo calculado por `facilityUsage` (sólo disposiciones vigentes). Si todas están pagadas, el saldo válido es cero.
2. Sin disposiciones, se usa el saldo capturado en la transacción. Si falta, se muestra N/D; no se usa el autorizado ni el saldo global del cliente. Una disposición sin importe tampoco produce un falso cero.
3. Utilización = saldo / autorizado cuando ambos permiten calcularla. La captura independiente de utilización ya no sustituye este cálculo.
4. El estado confirmado por el analista no se infiere de la ausencia de incidencias: sin captura se presenta Sin estatus. La evaluación automática de covenants sigue siendo una señal distinta.
5. Con saldos desconocidos, el dashboard identifica cuántas líneas carecen de saldo y no muestra una utilización agregada aparentemente completa.

No se cambiaron fórmulas de indicadores financieros, reglas de clasificación de cartera ni el importador de loan tapes. Los resultados que cambian son los saldos, utilizaciones, estados y conteos de CRM que antes venían de capturas duplicadas o del saldo global del cliente.

## Archivos

- `src/lib/crmTransactionLinks.ts`: proyección común por ID, vinculación y restauración de antecedentes.
- `src/lib/pipelineAnalytics.ts`: campos de vinculación y resumen sin duplicados ni líneas cerradas.
- `src/db/index.ts`: lectura común, paginada y por lotes, de transacciones y sus ajustes; las consultas de componentes siguen pasando por db.
- `src/components/crm/CrmPanel.tsx`: líneas conectadas, vínculos explícitos, antecedentes y manejo de errores de carga.
- `src/components/crm/CrmDashboardPage.tsx`: tabla por transacción y datos compartidos con el pipeline.
- `src/components/crm/KanbanBoard.tsx`: estado de las facilities en cada tarjeta de cliente.
- `src/components/clients/ClientDetail.tsx`: navegación de CRM a una facility específica.
- `src/components/transactions/TransactionPanel.tsx`: misma lectura de saldo/utilización, estado no capturado y apertura de la facility seleccionada.
- `src/components/dashboard/DashboardPage.tsx`: resumen conectado y aviso de saldos faltantes.
- `tests/crmTransactionLinks.test.ts`: cambios de datos, homónimos, cierres, datos faltantes, vínculo explícito y restauración.
- `tests/crmTransactionLinksDb.test.ts`: recarga de datos desde db, aislamiento de clientes y fallo de lectura sin simular un estado sano.

La verificación de persistencia usa datos simulados; no altera transacciones reales.

## Validación y publicación

- `npm run lint`: sin errores (también ejecutado dentro de la suite final).
- `npm test`: 288 pruebas aprobadas, cero fallos.
- `npm run build`: aprobado; ejecución local final de 28.02 segundos.
- `git diff --check`: aprobado.
- Producción: https://finmonitor-base.vercel.app/, despliegue final `dpl_DBnMD6kFMpxWjnWpKEuQHSK2CNiK`, READY. Se verificó que el dominio apunta a ese despliegue.
- Comprobación autenticada de lectura en producción: Red Girasol muestra `2025LP/0007` por $52,000,000 con estado confirmado Incumplimiento técnico y saldo/utilización N/D, pues no están capturados en la transacción; `2024HEXACAP/0035` por $5,000,000 queda Terminado, Sin monitoreo y saldo cero. La captura manual antigua permanece separada y disponible para vinculación explícita.
- Se comprobó que Ver / editar transacción abre `2025LP/0007` expandida y que la tabla general de CRM presenta ambas líneas con los mismos datos. La versión final distingue Documentación de Estado de transacción y avisa cuando el saldo agregado está incompleto.
- No se modificaron datos reales para probar cambios de montos o estados: las pruebas de escritura/recarga se realizaron con datos simulados. No se hicieron migraciones ni push de Git.
- Este documento también es un archivo nuevo de la entrega.
