# DUN / Buró vs. pasivos declarados y EEFF — 29 de octubre de 2026

## Uso

En el expediente del cliente se agregó **DUN / Buró**, junto a Pasivos Institucionales. El reporte DUN recibido mediante Syntage se usa como fuente de contraste; no se fabrica otro reporte de Buró ni un score.

1. Cargar el PDF DUN. La lectura con la IA configurada prepara una tabla editable, sin guardar automáticamente sus resultados.
2. Revisar RFC de la entidad consultada, corte de saldos, fecha de consulta, unidad del documento y cada crédito. La consulta no reemplaza la fecha de actualización de saldos.
3. Corregir filas, añadir observaciones y, si el nombre del otorgante difiere, seleccionar explícitamente su equivalencia en los pasivos.
4. Confirmar revisión y guardar. Se conserva el original en almacenamiento privado. Un fallo de almacenamiento o guardado mantiene la revisión abierta y no indica éxito.
5. Elegir DUN, corte de pasivos, EEFF y moneda. Se reutiliza el historial ya existente de Pasivos Institucionales.
6. Descargar Excel de conciliación o el original. Una nueva revisión añade un registro y conserva la anterior.

También se admite captura manual y tabla Excel/CSV con plantilla, como alternativas al PDF. El CSV se lee como texto UTF-8 y conserva fechas, acentos y cuentas enmascaradas.

## Qué compara

- DUN vs. pasivos: agrupación por acreedor y moneda, conservando cada crédito y contrato del DUN en el detalle. La relación histórica de pasivos no contiene contratos individuales; no se afirma una conciliación automática por contrato.
- Pasivos vs. EEFF: fondeo declarado contra `getMetric(totalDebt)` del mismo corte. Nunca se utiliza total pasivo como sustituto de deuda.
- Acreedores presentes en una sola fuente: **por aclarar**. No implica incumplimiento, ocultamiento ni liquidación; Buró puede no incluir todas las fuentes de fondeo.
- Cortes distintos, saldos sin fecha, otra moneda o saldo faltante: no se calcula una diferencia comparable.
- Los importes ausentes son N/D, no cero. Un cero explícito se conserva.
- No se convierten monedas. Un subtotal de una relación con monedas mezcladas no se compara con la deuda completa del balance.
- Un nombre similar no basta para unir acreedores: sólo nombres normalizados exactamente iguales o equivalencias explícitas del analista.
- El historial legado de pasivos está definido en pesos/MXN; los pasivos actuales conservan su propia moneda pero no se les inventa una fecha de corte.

La hoja Excel contiene fuentes, fechas, moneda, alcance, diferencias, notas y todos los créditos revisados, con límite, estatus y días de atraso sólo cuando fueron reportados. Los códigos MOP no se convierten en días.

## Integridad y persistencia

- RFC confirmado del DUN igual al RFC del cliente; se rechaza mezclar clientes o EEFF de otra entidad.
- Datos por cliente en `client_settings`, clave `finmonitor_dun_reports_v1`; no requiere migraciones.
- Acceso a datos y originales mediante `db`.
- Se vuelve a leer el historial antes de agregar una revisión para conservar revisiones guardadas después de la carga inicial. No añade bloqueo transaccional entre escritores simultáneos.
- La lectura estricta de ajustes se habilita sólo para estas fuentes: un timeout o dato inválido no se presenta como historial vacío ni habilita guardar sobre una carga fallida. El comportamiento de los consumidores existentes se conserva.
- No cambia importes de pasivos, EEFF, fórmulas o límites de covenants, ni estados de las transacciones.

## PDF y límites de verificación

El lector recorre todas las páginas, hasta 60 y 100,000 caracteres. Si hay páginas sin texto se utiliza lectura visual completa hasta 20 páginas; sobre esos límites se informa y se permite captura manual/Excel. No se muestra un recorte silencioso como documento completo. El límite de carga es 25 MB. Una respuesta JSON incompleta se rechaza, sin guardarla.

La calidad de extracción de un DUN real de Syntage sigue pendiente: no se recibió un documento del usuario. El flujo PDF se probó con un PDF ficticio de dos páginas y respuesta de IA simulada; la prueba comprueba que ambas páginas llegan a la lectura, no certifica la precisión de un modelo sobre el formato real. No se usaron claves reales ni se cargaron registros de prueba a producción.

## Reporte general

Se sustituyó la antigua hoja de SAT/Buró con score 712, saldos, acreedores y cumplimiento fiscal fijos de ejemplo. Ahora presenta un resumen del último DUN revisado y sus fuentes del mismo corte, o ausencia de datos. La sección fiscal sólo muestra el estado capturado del cliente. También se retiró el evento fijo que afirmaba una actualización de Buró con score 712. No se hizo una auditoría de todas las demás secciones del reporte general.

## Archivos de esta entrega

- `src/lib/dunReconciliation.ts`: normalización, validación, conciliación y definición de hojas Excel.
- `src/services/dunDocument.ts`: lectura completa del PDF, comprobación de páginas y preparación de revisión.
- `src/services/ai.ts`: extracción estructurada DUN usando la configuración existente de IA.
- `src/components/bureau/DunReconciliationPanel.tsx`: carga, revisión, selección de fuentes, historial, equivalencias, notas y exportación.
- `src/components/bureau/DunReportSummary.tsx`: resumen respaldado por las fuentes guardadas.
- `src/components/clients/ClientDetail.tsx`: pestaña DUN / Buró.
- `src/components/report/ReportView.tsx`: resumen real en lugar de cifras fijas de Buró.
- `src/db/index.ts`: opción de lectura estricta de ajustes.
- `tests/dunReconciliation.test.ts`, `tests/dunDocument.test.ts`, `tests/strictClientSetting.test.ts`.
- Este informe.

## Comprobaciones de interfaz

Con datos ficticios y almacenamiento simulado: CSV con encabezados acentuados; PDF completo de dos páginas; bloqueo de RFC distinto; campos editables antes de guardar; confirmación de revisión; recuperación del original; selección automática del mismo corte; diferencia de saldo por acreedor; saldo coincidente; cambio a otro corte que pasa a No comparable; equivalencia explícita de nombres; nueva revisión que conserva la anterior; resumen del reporte con los mismos importes. Las comprobaciones de interfaz no escribieron datos del cliente.

## Verificación técnica final

- `npm run lint`: cero errores.
- `npm test`: 379 pruebas aprobadas, cero fallos.
- `npm run build`: aprobado en 2 min 42 s.
- `git diff --check`: sin errores.
- Las pruebas nuevas cubren conciliación, ausencias/cero, monedas, fechas, identidad, deuda del balance, campos de importación, integridad del historial, límites del PDF y lectura estricta de ajustes.
- La descarga del Excel no se confirmó en el navegador integrado: al cargar las dependencias de exportación, el servidor de desarrollo recargó la prueba. Se verificaron las definiciones de ambas hojas con pruebas; no se afirma haber inspeccionado un Excel descargado desde producción.

## Publicación y recorrido en producción

- Publicación confirmada Ready: `dpl_o1fUa2tArHj5yxPBZL2dDenpFaDV`.
- Alias: https://finmonitor-base.vercel.app
- Versión: https://finmonitor-base-rkhd6xxky-rbarron-9764s-projects.vercel.app
- Tras recargar producción, se abrió Red Girasol y la pestaña DUN / Buró: carga las fuentes y muestra que todavía no hay un DUN revisado, con Cargar DUN habilitado. No se guardó ninguna fila de prueba en producción.
- El Reporte general muestra Sin DUN revisado y Sin dato fiscal, sin el score 712 ni los saldos de ejemplo que tenía esa hoja.
- Se dejó abierta la pestaña DUN / Buró del cliente.
- Evidencia visual: `/Users/syscap/Documents/FinMonitor Analisis/2026-10-29/dun-produccion.png`.
