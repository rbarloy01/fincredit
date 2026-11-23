# Líneas de monitoreo y antecedentes de CRM

## Hallazgo en producción

En Red Girasol existen dos transacciones: 2025LP/0007 (Monitoring, autorizado $52 millones) y 2024HEXACAP/0035 (Terminado, autorizado $5 millones). CRM también conserva una captura manual 2025LP0007 de $50 millones y saldo aproximado $34.67 millones. Antes aparecían las tres tarjetas bajo Líneas de monitoreo, mezclando datos actuales y antecedentes. No se encontró una tercera transacción en la pantalla de Transacciones.

## Corrección general

- Se muestran por separado las líneas actuales, las transacciones cerradas o sin monitoreo y las capturas manuales anteriores.
- Sólo las líneas actuales se abren inicialmente. Los antecedentes permanecen consultables y permiten vinculación explícita y restauración.
- Se conservan los índices originales para que editar o vincular una captura dentro de su grupo no afecte otra fila.
- La proyección de CRM admite una sola fila por ID de transacción, incluso si una lectura repite ese ID. Transacciones distintas con nombres iguales siguen separadas.
- Las cifras actuales siguen viniendo de Transacciones. No se toma el saldo de una captura anterior para rellenar un N/D, ni se fusionan contratos por parecido de nombre.
- No se modificaron registros de producción, fórmulas financieras ni importación de loan tapes.

## Archivos de esta corrección

- src/lib/crmTransactionLinks.ts
- src/components/crm/CrmPanel.tsx
- tests/crmTransactionLinks.test.ts
- Este documento.

## Validación

- npm run lint: cero errores.
- npm test: 381 pruebas aprobadas, cero fallos.
- npm run build: aprobado (36.92 s).
- Las dos pruebas nuevas cubren separación de estados, índices originales, vínculo/restauración, saldo faltante, ID repetido y antecedentes huérfanos.

## Producción

Despliegue dpl_EiD9D8gj7kkkK3LdGhDXWsR4brwN confirmado Ready y asociado a https://finmonitor-base.vercel.app/. Se recargó el dominio y se abrió Red Girasol → CRM: Líneas actuales (1), Transacciones cerradas o sin monitoreo (1), Capturas anteriores sin vincular (1). La línea actual muestra $52 millones y saldo N/D; la captura anterior no rellena ese saldo. No se guardaron cambios en los datos del cliente.

Evidencia: /Users/syscap/Documents/FinMonitor Analisis/2026-10-30/lineas-monitoreo-produccion.png

## Ajuste solicitado: retirar capturas sin vínculo de la pantalla

Se retiró el grupo de capturas anteriores sin vincular de CRM. Sólo se muestran líneas actuales y transacciones cerradas o sin monitoreo, con los antecedentes ya vinculados dentro de cada transacción. Las capturas independientes guardadas no se borran ni se asignan automáticamente a una facility.

Archivos de este ajuste: src/components/crm/CrmPanel.tsx y este informe. Se verificó nuevamente lint (sin errores), npm test (381 pruebas aprobadas) y build (aprobado).

Ajuste publicado: dpl_E19PSXtVx9zjT6KJwAG2cKLx6pVK, Ready, alias https://finmonitor-base.vercel.app/. Verificado en Red Girasol → CRM tras recargar: una línea actual, una cerrada y ninguna sección de capturas anteriores sin vincular. Evidencia: /Users/syscap/Documents/FinMonitor Analisis/2026-10-30/monitoreo-sin-capturas.png.
